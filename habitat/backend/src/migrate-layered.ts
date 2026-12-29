// One-shot L1/L2 boundary migration. Runs in a one-off container from the
// NEW image against a STOPPED habitat volume; production never re-seeds
// automatically on every boot. Creates the verified sparse product checkout,
// preserves any live fork delta as a product commit, and only then detaches
// the legacy modules/_core tree from the private layer.
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { SystemLayer, type SystemChange } from './system-layer';

export interface MigrationResult {
  already: boolean;
  productCommit: string | null;
  migratedModules: string[];
  detachedPrivatePaths: number;
  retiredLegacyKit: boolean;
}

// The old writable layout kept a seeded copy of the authoring kit under
// L2 authoring/. Product source owns the kit now at L1 system/authoring;
// the L2 copy is stale and was never private user data. Retire it only
// when the active product kit exists, preserving private ancestry by
// detaching the index entries rather than committing a deletion.
function retireLegacyPrivateKit(dataDir: string): boolean {
  const legacy = path.join(dataDir, 'authoring');
  const active = path.join(dataDir, 'system', 'authoring');
  if (!fs.existsSync(legacy) || !fs.existsSync(active)) return false;
  if (fs.existsSync(path.join(dataDir, '.git'))) {
    execFileSync('git', ['-C', dataDir, 'rm', '--cached', '--ignore-unmatch', '-q', '-r', '--', 'authoring']);
  }
  fs.rmSync(legacy, { recursive: true, force: true });
  return true;
}

// Keep the nested product checkout and system internals out of private
// git status. Versioning already path-limits commits; this prevents the
// separate repos from looking like dirty private state.
function excludeSystemInternals(dataDir: string): void {
  if (!fs.existsSync(path.join(dataDir, '.git', 'info'))) return;
  const file = path.join(dataDir, '.git', 'info', 'exclude');
  const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const wanted = ['/system/', '/.system-state/', '/.module-cache/'];
  const missing = wanted.filter((entry) => !current.split(/\r?\n/).includes(entry));
  if (!missing.length) return;
  const prefix = current && !current.endsWith('\n') ? '\n' : '';
  fs.writeFileSync(file, `${current}${prefix}${missing.join('\n')}\n`);
}

function walkFiles(root: string, rel = ''): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
    const p = rel ? `${rel}/${e.name}` : e.name;
    if (e.isSymbolicLink()) throw new Error(`legacy module contains a symlink; refusing migration: ${p}`);
    if (e.isDirectory()) out.push(...walkFiles(root, p));
    else if (e.isFile()) out.push(p);
    else throw new Error(`legacy module contains an unsupported entry: ${p}`);
  }
  return out.sort();
}

function asText(buf: Buffer, rel: string): string {
  const text = buf.toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(buf)) throw new Error(`legacy product file is not UTF-8 text: ${rel}`);
  return text;
}

export async function migrateLayered(opts: {
  dataDir: string;
  releaseRoot?: string;
  factoryRoot?: string;
  validator?: (candidateRoot: string) => Promise<void>;
  recovery?: boolean;
}): Promise<MigrationResult> {
  const { dataDir } = opts;
  const factoryRoot = opts.releaseRoot ?? opts.factoryRoot ?? '';
  const legacyRoot = path.join(dataDir, 'modules', '_core');
  const systemRoot = path.join(dataDir, 'system');
  if (fs.existsSync(systemRoot)) {
    const retiredLegacyKit = retireLegacyPrivateKit(dataDir);
    excludeSystemInternals(dataDir);
    return { already: true, productCommit: null, migratedModules: [], detachedPrivatePaths: 0, retiredLegacyKit };
  }

  if (!factoryRoot || !fs.existsSync(path.join(factoryRoot, 'product-release.json'))) throw new Error('no host product release mounted for migration');
  const layer = new SystemLayer({ dataDir, releaseRoot: factoryRoot, validator: opts.validator, recovery: opts.recovery });
  let bootstrapped = false;
  let detached = false;
  let detachedCount = 0;
  let localCommit: string | null = null;
  const migrated: string[] = [];
  try {
    const boot = await layer.bootstrap();
    if (!boot.available || boot.state === 'error') throw new Error(boot.message ?? 'product bootstrap failed');
    bootstrapped = true;
    if (!layer.hasRepo()) throw new Error('product bootstrap did not create the system checkout');

    const hasLegacy = fs.existsSync(legacyRoot);
    if (hasLegacy) {
      const legacyDirs = fs.readdirSync(legacyRoot, { withFileTypes: true });
      if (legacyDirs.some((e) => !e.isDirectory())) throw new Error('unexpected non-directory entry inside legacy modules/_core; refusing migration');
      for (const dir of legacyDirs.sort((a, b) => a.name.localeCompare(b.name))) {
        const name = dir.name;
        const oldDir = path.join(legacyRoot, name);
        const productDir = path.join(layer.modulesRoot, '_core', name);
        const oldFiles = walkFiles(oldDir).filter((p) => p !== '.forked.json');
        const productFiles = fs.existsSync(productDir) ? walkFiles(productDir).filter((p) => p !== '.forked.json') : [];
        const changes: SystemChange[] = [];
        const oldSet = new Set(oldFiles);
        const productSet = new Set(productFiles);
        for (const rel of oldFiles) {
          const oldBytes = fs.readFileSync(path.join(oldDir, rel));
          const target = path.join(productDir, rel);
          const current = productSet.has(rel) ? fs.readFileSync(target) : null;
          if (!current || !current.equals(oldBytes)) {
            changes.push({ path: `modules/_core/${name}/${rel}`, content: asText(oldBytes, `modules/_core/${name}/${rel}`) });
          }
        }
        for (const rel of productFiles) {
          if (!oldSet.has(rel)) changes.push({ path: `modules/_core/${name}/${rel}`, content: null });
        }
        if (changes.length) {
          const out = await layer.editChangeset(changes, `layer migration: preserve local modules/_core/${name} content`);
          localCommit = out.commit;
        }
        migrated.push(name);
      }

      // Only after every product commit is validated and live. The private
      // repository keeps its ancestry and all private files untouched; its
      // index drops product paths without creating a private commit.
      if (fs.existsSync(path.join(dataDir, '.git'))) {
        const tracked = execFileSync('git', ['-C', dataDir, 'ls-files', '-z', '--', 'modules/_core'], { encoding: 'utf8' })
          .split('\0').filter(Boolean);
        detachedCount = tracked.length;
        if (tracked.length) execFileSync('git', ['-C', dataDir, 'rm', '--cached', '--ignore-unmatch', '-q', '-r', '--', 'modules/_core']);
      }
      fs.rmSync(legacyRoot, { recursive: true, force: true });
      detached = true;
    }
    const retiredLegacyKit = retireLegacyPrivateKit(dataDir);
    excludeSystemInternals(dataDir);
    return { already: false, productCommit: localCommit, migratedModules: migrated, detachedPrivatePaths: detachedCount, retiredLegacyKit };
  } catch (err) {
    // Before touching the private layer, a failed migration removes only its
    // own newly-created product checkout so a corrected retry starts clean.
    if (bootstrapped && !detached) {
      try { fs.rmSync(systemRoot, { recursive: true, force: true }); } catch { /* snapshot remains the recovery floor */ }
    }
    throw err;
  }
}

if (require.main === module) {
  const dataDir = process.env.DATA_DIR || '/l1';
  const releaseRoot = process.env.CA_RELEASE_DIR || '/release';
  if (!fs.existsSync(path.join(releaseRoot, 'product-release.json'))) {
    console.error(`migrate-layered: no host product release mounted at ${releaseRoot}`);
    process.exitCode = 1;
  } else {
    void (async () => {
      const { ModuleHost } = await import('./modules');
      const layer = new SystemLayer({ dataDir, releaseRoot });
      const validator = async (candidateRoot: string): Promise<void> => {
        const validatorPrivate = path.join(dataDir, '.system-state', 'validator-private');
        fs.mkdirSync(validatorPrivate, { recursive: true });
        const candidate = new ModuleHost({
          productRoot: path.join(candidateRoot, 'modules'),
          writableRoot: validatorPrivate,
          dataDir,
          cacheDir: path.join(dataDir, '.module-cache'),
        });
        await candidate.validateAll();
      };
      const result = await migrateLayered({ dataDir, releaseRoot, validator });
      if (result.already) {
        console.log(`layer migration: already migrated (/l1/system exists); legacy_kit_retired=${result.retiredLegacyKit}`);
      } else {
        console.log(`layer migration: complete — modules=${result.migratedModules.join(', ') || 'none'}, local_product_commit=${result.productCommit ?? 'none'}, private_index_paths_detached=${result.detachedPrivatePaths}, legacy_kit_retired=${result.retiredLegacyKit}`);
      }
    })().catch((err) => { console.error(`layer migration failed: ${err instanceof Error ? err.message : String(err)}`); process.exitCode = 1; });
  }
}

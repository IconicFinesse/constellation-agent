// module_scaffold (0.78.0): stamp the authoring kit's module template
// into the writable layer as a new user module — the first step of
// Brauk's prototype-in-CA workflow, made one gated call. The manifest
// is validated with ModuleHost's own validator BEFORE anything lands
// on disk; the writes ride the versioning path (noteChange per file),
// and the tool's success check is the module's own index entry after
// a rescan: scaffolded means loaded, or the result says why not.
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { parseYaml } from './yaml';
import { validateManifest, type ModuleHost } from './modules';
import { noteChange, flushVersioning } from './versioning';
import { getL0Root } from './files';

let hostRef: ModuleHost | null = null;
export function setScaffoldHost(host: ModuleHost | null): void { hostRef = host; }

/** User modules are Brauk's: the writable layer's one author tree. */
export const SCAFFOLD_AUTHOR = 'brauk';
const MODULE_NAME_RE = /^[a-z][a-z0-9-]*$/;

function titleCase(name: string): string {
  return name.split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

export async function scaffoldModule(dataDir: string, args: { name?: unknown; title?: unknown }): Promise<string> {
  const name = typeof args.name === 'string' ? args.name : '';
  if (!MODULE_NAME_RE.test(name)) throw new Error(`module name invalid: "${name}" (lowercase letters, digits, hyphens; must start with a letter)`);
  const title = typeof args.title === 'string' && args.title.trim() ? args.title.trim() : titleCase(name);
  const target = path.join(dataDir, 'modules', SCAFFOLD_AUTHOR, name);
  if (fs.existsSync(target)) throw new Error(`module already exists: ${SCAFFOLD_AUTHOR}/${name} — refusing to overwrite`);
  const templateDir = path.join(getL0Root(), 'authoring', 'development', 'module-template');
  if (!fs.existsSync(path.join(templateDir, 'module.yaml'))) throw new Error('module template not found in the authoring kit');
  const toolName = `${name.replaceAll('-', '_')}_ping`;
  const substitute = (text: string): string => text
    .replaceAll('My Module', title)
    .replaceAll('<Module Name>', title)
    .replaceAll('my_module_ping', toolName)
    .replaceAll('my-module', name);
  // Read + substitute everything first; validate before writing, so a
  // bad scaffold never half-exists in the layer.
  const files = fs.readdirSync(templateDir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name);
  const written: { rel: string; content: string }[] = [];
  for (const f of files) {
    written.push({ rel: f, content: substitute(fs.readFileSync(path.join(templateDir, f), 'utf8')) });
  }
  const yamlFile = written.find((w) => w.rel === 'module.yaml');
  if (!yamlFile) throw new Error('module template has no module.yaml');
  validateManifest(parseYaml(yamlFile.content), name); // throws on any contract break
  fs.mkdirSync(target, { recursive: true });
  for (const w of written) {
    fs.writeFileSync(path.join(target, w.rel), w.content, 'utf8');
    noteChange(dataDir, `modules/${SCAFFOLD_AUTHOR}/${name}/${w.rel}`, 'module scaffolded');
  }
  await flushVersioning();
  let status = 'written (module host unavailable to confirm the load)';
  if (hostRef) {
    await hostRef.scan();
    const info = hostRef.listModules().find((m) => m.author === SCAFFOLD_AUTHOR && m.name === name);
    if (info?.status === 'loaded') status = 'loaded — its view, store, and tools are live';
    else if (info) status = `written but NOT loaded: ${info.status}${info.loadError ? ` — ${info.loadError}` : ''}`;
    else status = 'written but not present in the module index after rescan';
  }
  return `Scaffolded ${SCAFFOLD_AUTHOR}/${name} "${title}" from the kit template (${written.length} files, versioned as a layer commit). Status: ${status}. Its files live at modules/${SCAFFOLD_AUTHOR}/${name}/ — edit them to make the module yours.`;
}

// module_fork (0.81.0): take over a SHIPPED module for modification
// by copying its whole tree from L0 into the writable layer at
// modules/_core/<name>/ — Brauk's ruling (CA's handoff of
// 2026-12-19): whole-copy is the supported path, never a handful of
// per-file shadows that leave the module split across layers. The
// copy carries a .forked.json provenance record (image version +
// source tree hash) so a later L0 can be diffed against what the
// copy was taken from; the copy does NOT track L0 afterwards.

function walkFiles(dir: string, base = ''): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...walkFiles(path.join(dir, e.name), rel));
    else if (e.isFile()) out.push(rel);
  }
  return out.sort();
}

function treeHash(dir: string, files: string[]): string {
  const h = crypto.createHash('sha256');
  for (const rel of files) {
    h.update(rel);
    h.update('\0');
    h.update(fs.readFileSync(path.join(dir, rel)));
    h.update('\0');
  }
  return h.digest('hex');
}

export async function forkModule(dataDir: string, args: { name?: unknown }): Promise<string> {
  const name = typeof args.name === 'string' ? args.name : '';
  if (!MODULE_NAME_RE.test(name)) throw new Error(`module name invalid: "${name}" (lowercase letters, digits, hyphens; must start with a letter)`);
  const srcDir = path.join(getL0Root(), 'modules', '_core', name);
  if (!fs.existsSync(path.join(srcDir, 'module.yaml'))) throw new Error(`no shipped module named _core/${name} (no module.yaml in the image layer)`);
  const target = path.join(dataDir, 'modules', '_core', name);
  if (fs.existsSync(target)) throw new Error(`_core/${name} already exists in the writable layer — refusing to overwrite (remove the copy first if a re-fork is intended)`);
  const files = walkFiles(srcDir);
  const sourceTreeHash = treeHash(srcDir, files);
  let fromImage = 'unknown';
  try { fromImage = fs.readFileSync(path.join(getL0Root(), 'VERSION'), 'utf8').trim() || 'unknown'; } catch { /* an image without a VERSION stamp */ }
  const record = { module: `_core/${name}`, fromImage, forkedAt: new Date().toISOString(), sourceTreeHash };
  fs.mkdirSync(target, { recursive: true });
  for (const rel of files) {
    const dest = path.join(target, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(srcDir, rel), dest);
    noteChange(dataDir, `modules/_core/${name}/${rel}`, 'module forked from L0');
  }
  fs.writeFileSync(path.join(target, '.forked.json'), JSON.stringify(record, null, 2) + '\n', 'utf8');
  noteChange(dataDir, `modules/_core/${name}/.forked.json`, 'module forked from L0');
  await flushVersioning();
  let status = 'copied (module host unavailable to confirm the load)';
  if (hostRef) {
    await hostRef.scan();
    const info = hostRef.listModules().find((m) => m.author === '_core' && m.name === name);
    if (info?.status === 'loaded') status = 'loaded — the writable copy now wins over the shipped module';
    else if (info) status = `copied but NOT loaded: ${info.status}${info.loadError ? ` — ${info.loadError}` : ''}`;
    else status = 'copied but not present in the module index after rescan';
  }
  return `Forked _core/${name} from ${fromImage} into the writable layer (${files.length} files, versioned as a layer commit). Status: ${status}. The copy at modules/_core/${name}/ is now the live module and no longer tracks the shipped version; its .forked.json records the source it was taken from.`;
}

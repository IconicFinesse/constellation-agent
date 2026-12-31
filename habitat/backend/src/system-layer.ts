// The editable system layer: L1 is a sparse working checkout of the
// public product repository at <dataDir>/system. Image updates arrive
// as a verified local git bundle; ordinary changes are validated
// changesets committed on `live`. Nothing here touches L2 or a remote.
import * as fs from 'fs';
import * as path from 'path';
import { execFile } from 'child_process';
import * as crypto from 'crypto';
import { systemRootFor } from './files';

export const PRODUCT_TREES = ['modules/_core', 'authoring', 'starter', 'root'] as const;
export const PRODUCT_PATHSPECS = [...PRODUCT_TREES];
export const PRODUCT_STATE_DIR = '.system-state';

export type SystemState = 'not-installed' | 'unavailable' | 'current' | 'pending' | 'requested' | 'deferred' | 'dirty' | 'conflict' | 'error';

export interface ReleaseInfo {
  version: string;
  commit: string;
  releaseTag?: string;
  bundleSha256?: string;
}

export interface SystemCommit {
  hash: string;
  subject: string;
  paths: string[];
}

export interface SystemStatus {
  available: boolean;
  version: string;
  recovery: boolean;
  seededCommit: string | null;
  liveCommit: string | null;
  targetCommit: string | null;
  state: SystemState;
  action?: 'fast-forwarded' | 'merged';
  message: string | null;
  localCommits: number;
  localLog: SystemCommit[];
  changedPaths: string[];
  releaseChangedPaths: string[];
}

export interface SystemChange { path: string; content: string | null }
export interface SystemOptions {
  dataDir: string;
  /** Optional host-supplied release bundle directory. Never shipped in L0. */
  releaseRoot?: string;
  /** Legacy option name kept for older callers/tests. */
  factoryRoot?: string;
  validator?: (candidateRoot: string) => Promise<void>;
  recovery?: boolean;
}

class GitError extends Error { constructor(message: string) { super(message); } }
class ConflictError extends Error { constructor(message: string) { super(message); } }

function gitEnv(): NodeJS.ProcessEnv {
  return { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1' };
}

function git(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, timeout: 60_000, maxBuffer: 32 * 1024 * 1024, env: gitEnv() }, (err, stdout, stderr) => {
      if (!err) return resolve(String(stdout));
      reject(new GitError(`${String(stderr || stdout).trim().split('\n').slice(0, 3).join(' ')}`.trim() || 'git failed'));
    });
  });
}

async function gitTry(cwd: string, args: string[]): Promise<{ ok: boolean; out: string }> {
  try { return { ok: true, out: await git(cwd, args) }; }
  catch (err) { return { ok: false, out: err instanceof Error ? err.message : String(err) }; }
}

export function normalizeProductPath(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  let clean = input.replace(/\\/g, '/').replace(/^\/+/, '');
  if (clean === 'L1') return '';
  if (clean.startsWith('L1/')) clean = clean.slice(3);
  if (!clean || clean.includes('\0') || clean.split('/').some((s) => s === '..' || s === '.' || s === '')) return null;
  if (clean.startsWith('modules/')) {
    if (clean !== 'modules/_core' && !clean.startsWith('modules/_core/')) return null;
    return clean;
  }
  if (clean === 'authoring' || clean.startsWith('authoring/')) return clean;
  if (clean === 'starter' || clean.startsWith('starter/')) return clean;
  if (clean === 'root/AGENTS.md') return clean;
  return null;
}

export function isProductChangePath(rel: string): boolean {
  return normalizeProductPath(rel) !== null && normalizeProductPath(rel) !== '';
}

function parseRelease(file: string): ReleaseInfo | null {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<ReleaseInfo>;
    if (typeof raw.version !== 'string' || !raw.version || typeof raw.commit !== 'string' || !/^[0-9a-f]{40}$/i.test(raw.commit)) return null;
    return {
      version: raw.version,
      commit: raw.commit,
      ...(typeof raw.releaseTag === 'string' ? { releaseTag: raw.releaseTag } : {}),
      ...(typeof raw.bundleSha256 === 'string' ? { bundleSha256: raw.bundleSha256 } : {}),
    };
  } catch { return null; }
}

function readRelease(releaseRoot: string): ReleaseInfo | null {
  return parseRelease(path.join(releaseRoot, 'product-release.json'));
}

function readInstalledRelease(dataDir: string): ReleaseInfo | null {
  return parseRelease(path.join(dataDir, PRODUCT_STATE_DIR, 'installed-release.json'));
}

function shortCommit(value: string | null): string | null { return value ? value.slice(0, 8) : null; }

export class SystemLayer {
  readonly dataDir: string;
  readonly root: string;
  readonly modulesRoot: string;
  readonly factoryRoot: string;
  readonly release: ReleaseInfo | null;
  private readonly installed: ReleaseInfo | null;
  recovery: boolean;
  private validator: ((candidateRoot: string) => Promise<void>) | null;
  private chain: Promise<void> = Promise.resolve();
  private target: string | null = null;
  private last: SystemStatus | null = null;
  private onActivated: (() => Promise<void> | void) | null = null;

  constructor(opts: SystemOptions) {
    this.dataDir = opts.dataDir;
    this.root = systemRootFor(opts.dataDir);
    this.modulesRoot = path.join(this.root, 'modules');
    this.factoryRoot = opts.releaseRoot ?? opts.factoryRoot ?? '';
    this.release = this.factoryRoot ? readRelease(this.factoryRoot) : null;
    this.installed = readInstalledRelease(opts.dataDir);
    this.recovery = opts.recovery === true;
    this.validator = opts.validator ?? null;
  }

  setValidator(fn: (candidateRoot: string) => Promise<void>): void { this.validator = fn; }
  setActivatedHook(fn: () => Promise<void> | void): void { this.onActivated = fn; }

  private async run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(fn);
    this.chain = next.then(() => undefined, () => undefined);
    return next;
  }

  private g(args: string[]): Promise<string> { return git(this.root, args); }
  private gtry(args: string[]): Promise<{ ok: boolean; out: string }> { return gitTry(this.root, args); }

  hasOfferedRelease(): boolean { return !!this.release && fs.existsSync(this.bundlePath()); }
  versionLabel(): string { return this.release?.version ?? this.installed?.version ?? 'unavailable'; }
  private persistInstalled(release: ReleaseInfo): void {
    const root = path.join(this.dataDir, PRODUCT_STATE_DIR);
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, 'installed-release.json'), JSON.stringify(release, null, 2) + '\n', 'utf8');
  }
  private bundlePath(): string { return this.factoryRoot ? path.join(this.factoryRoot, 'product.bundle') : ''; }
  private verifyBundleIdentity(): void {
    if (this.release?.bundleSha256) {
      const actual = crypto.createHash('sha256').update(fs.readFileSync(this.bundlePath())).digest('hex');
      if (actual !== this.release.bundleSha256.toLowerCase()) throw new Error('product bundle SHA-256 does not match product-release.json');
    }
  }
  private assertProductCheckout(root: string): void {
    const present: string[] = [];
    const walk = (dir: string, prefix: string): void => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.name === '.git') continue;
        const rel = prefix ? `${prefix}/${e.name}` : e.name;
        const full = path.join(dir, e.name);
        if (e.isSymbolicLink()) throw new Error(`product checkout contains a symlink outside the allowlist: ${rel}`);
        if (e.isDirectory()) walk(full, rel);
        else present.push(rel);
      }
    };
    walk(root, '');
    const bad = present.filter((p) => !isProductChangePath(p) && p !== 'root/AGENTS.md');
    if (!present.length || bad.length) throw new Error(`checkout contains paths outside the product allowlist: ${bad.slice(0, 3).join(', ') || 'no product files'}`);
  }
  hasRepo(): boolean { return fs.existsSync(path.join(this.root, '.git')); }

  private async rev(ref: string): Promise<string | null> {
    const r = await this.gtry(['rev-parse', '--verify', `${ref}^{commit}`]);
    return r.ok ? r.out.trim() : null;
  }

  private async ref(name: string): Promise<string | null> { return this.rev(`refs/ca2/${name}`); }

  private statusBase(state: SystemState, message: string | null): SystemStatus {
    const version = this.versionLabel();
    return {
      available: this.hasRepo(), version, recovery: this.recovery,
      seededCommit: null, liveCommit: null, targetCommit: null, state, message,
      localCommits: 0, localLog: [], changedPaths: [], releaseChangedPaths: [],
    };
  }

  /** Materialize L1 once from the verified local bundle. Never resets an
   *  existing checkout and never adopts a partial staging directory. */
  bootstrap(): Promise<SystemStatus> {
    return this.run(async () => {
      if (this.hasRepo()) {
        const seeded = await this.ref('seeded');
        if (!seeded) return this.statusBase('error', 'system repository exists without refs/ca2/seeded');
        if (this.release && this.release.commit === seeded && !this.installed) this.persistInstalled(this.release);
        return this.inspect('current', null);
      }
      const release = this.release;
      if (!release || !this.hasOfferedRelease()) return this.statusBase('not-installed', 'product is not installed; import a release bundle from the host');
      const stateRoot = path.join(this.dataDir, PRODUCT_STATE_DIR);
      fs.mkdirSync(stateRoot, { recursive: true });
      const tmp = fs.mkdtempSync(path.join(stateRoot, 'bootstrap-'));
      try {
        this.verifyBundleIdentity();
        await git(stateRoot, ['clone', '--no-checkout', this.bundlePath(), tmp]);
        await git(tmp, ['config', 'user.name', 'Constellation Agent']);
        await git(tmp, ['config', 'user.email', 'ca@localhost']);
        await git(tmp, ['sparse-checkout', 'init', '--no-cone']);
        await git(tmp, ['sparse-checkout', 'set', '--no-cone', ...PRODUCT_TREES.map((t) => `/${t}/`)]);
        await git(tmp, ['switch', '-c', 'live', release.commit]);
        const head = (await git(tmp, ['rev-parse', 'HEAD'])).trim();
        if (head !== release.commit) throw new Error('product bundle commit does not match product-release.json');
        await git(tmp, ['update-ref', 'refs/ca2/seeded', head]);
        await git(tmp, ['remote', 'set-url', 'origin', this.bundlePath()]);
        // Commit-time safety: checked-out files may only be declared
        // product paths; unrelated public source stays sparse/absent.
        this.assertProductCheckout(tmp);
        if (fs.existsSync(this.root)) throw new Error('system root appeared during bootstrap — refusing to overwrite');
        fs.renameSync(tmp, this.root);
        this.persistInstalled(release);
        return this.inspect('current', null);
      } catch (err) {
        try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ }
        return this.statusBase('error', `system bootstrap failed: ${err instanceof Error ? err.message : 'unknown error'}`);
      }
    });
  }

  private async dirtyPaths(): Promise<string[]> {
    const out = await gitTry(this.root, ['status', '--porcelain', '--', ...PRODUCT_PATHSPECS]);
    if (!out.ok) return [];
    return out.out.split('\n').filter(Boolean).map((l) => l.replace(/^.../, '').trim());
  }

  private async commitCount(fromRef: string, toRef: string): Promise<number> {
    const r = await this.gtry(['rev-list', '--count', `${fromRef}..${toRef}`]);
    if (!r.ok) return 0;
    const n = Number(r.out.trim());
    return Number.isFinite(n) ? n : 0;
  }

  private async isAncestor(older: string, newer: string): Promise<boolean> {
    return (await this.gtry(['merge-base', '--is-ancestor', older, newer])).ok;
  }

  private async differenceCount(seeded: string, live: string): Promise<number> {
    if (seeded === live) return 0;
    const normal = await this.commitCount(seeded, live);
    if (normal > 0) return normal;
    return await this.commitCount(live, seeded);
  }

  private async names(from: string, to: string): Promise<string[]> {
    const r = await this.gtry(['diff', '--name-only', from, to, '--', ...PRODUCT_PATHSPECS]);
    return r.ok ? r.out.split('\n').filter(Boolean) : [];
  }

  private async localLog(seeded: string | null, live: string | null): Promise<SystemCommit[]> {
    if (!seeded || !live || seeded === live) return [];
    const r = await this.gtry(['log', '--no-merges', '--max-count=100', '--format=@@@%h%x09%s', '--name-only', `${seeded}..live`, '--', ...PRODUCT_PATHSPECS]);
    if (!r.ok) return [];
    const commits: SystemCommit[] = [];
    for (const raw of r.out.split('\n')) {
      const line = raw.trimEnd();
      if (line.startsWith('@@@')) {
        const [hash, ...rest] = line.slice(3).split('\t');
        commits.push({ hash, subject: rest.join('\t'), paths: [] });
      } else if (line.trim() && commits.length) {
        commits[commits.length - 1].paths.push(line.trim());
      }
    }
    return commits;
  }

  private async inspect(state: SystemState, message: string | null, action?: SystemStatus['action']): Promise<SystemStatus> {
    if (!this.hasRepo()) return this.statusBase(this.recovery ? 'current' : state, message);
    const seeded = await this.ref('seeded');
    const live = await this.rev('live');
    const target = this.target ?? seeded;
    const status: SystemStatus = {
      available: true,
      version: this.versionLabel(),
      recovery: this.recovery,
      seededCommit: shortCommit(seeded),
      liveCommit: shortCommit(live),
      targetCommit: shortCommit(target),
      state: this.recovery ? 'current' : state,
      message,
      localCommits: seeded && live ? await this.differenceCount(seeded, live) : 0,
      localLog: await this.localLog(seeded, live),
      changedPaths: seeded && live ? await this.names('refs/ca2/seeded', 'live') : [],
      releaseChangedPaths: seeded && target && target !== seeded ? await this.names('refs/ca2/seeded', target) : [],
    };
    if (action) status.action = action;
    this.last = status;
    return status;
  }

  status(): Promise<SystemStatus> {
    return this.run(async () => {
      if (!this.hasRepo()) return this.statusBase('not-installed', 'product is not installed; import a release bundle from the host');
      const seeded = await this.ref('seeded');
      const live = await this.rev('live');
      if (!seeded || !live) return this.statusBase('error', 'system refs are incomplete');
      const offered = this.hasOfferedRelease();
      const target = this.target ?? (offered && this.release ? this.release.commit : seeded);
      const deferred = await this.ref('deferred');
      const requested = await this.ref('requested');
      if (target === seeded) {
        if (!(await this.isAncestor(seeded, live))) return this.inspect('pending', 'live product differs from the accepted release; applying the accepted release restores it');
        return this.inspect('current', null);
      }
      if (deferred === target) return this.inspect('deferred', 'this release update is deferred');
      if (requested === target) return this.inspect('requested', 'release accepted for the next start');
      const dirty = await this.dirtyPaths();
      if (dirty.length) return this.inspect('dirty', `uncommitted product paths: ${dirty.slice(0, 5).join(', ')}`);
      return this.inspect('pending', 'new product release available');
    });
  }

  private async fetchTarget(): Promise<string | null> {
    if (!this.release) return null;
    this.verifyBundleIdentity();
    await this.g(['fetch', '--force', '--no-tags', this.bundlePath(), 'HEAD:refs/ca2/fetched/HEAD']);
    const fetched = await this.rev('refs/ca2/fetched/HEAD');
    if (!fetched || fetched !== this.release.commit) throw new Error('product bundle HEAD does not match product-release.json');
    this.target = fetched;
    return fetched;
  }

  /** Startup classification: unedited product fast-forwards, local
   *  commits wait, and no candidate can touch live before validation. */
  prepareBoot(): Promise<SystemStatus> {
    return this.run(async () => {
      if (!this.hasRepo()) return this.statusBase('not-installed', 'product is not installed; import a release bundle from the host');
      if (this.recovery) return this.inspect('current', 'recovery mode: modules disabled');
      if (!this.hasOfferedRelease()) {
        const seeded = await this.ref('seeded');
        const live = await this.rev('live');
        if (!seeded || !live) return this.inspect('error', 'system refs are incomplete');
        if (await this.isAncestor(seeded, live)) return this.inspect('current', null);
        return this.inspect('pending', 'live product differs from the accepted release; import a release bundle from the host to restore it');
      }
      try {
        await this.fetchTarget();
      } catch (err) {
        return this.inspect('error', `product release fetch refused: ${err instanceof Error ? err.message : 'unknown error'}`);
      }
      const seeded = await this.ref('seeded');
      const live = await this.rev('live');
      const target = this.target;
      if (!seeded || !live || !target) return this.inspect('error', 'system refs are incomplete');
      const deferred = await this.ref('deferred');
      if (deferred === target) return this.inspect('deferred', 'this release update is deferred');
      const dirty = await this.dirtyPaths();
      if (dirty.length) return this.inspect('dirty', `uncommitted product paths: ${dirty.slice(0, 5).join(', ')}`);
      if (target === seeded) {
        if (await this.isAncestor(seeded, live)) return this.inspect('current', null);
        const requested = await this.ref('requested');
        if (requested !== seeded) return this.inspect('pending', 'live product differs from the accepted release; request apply to restore accepted');
        try {
          await this.applyTransaction('fast-forward', seeded);
          return this.inspect('current', 'accepted release restored', 'fast-forwarded');
        } catch (err) {
          return this.inspect('error', `accepted release restore refused; live product unchanged: ${err instanceof Error ? err.message : 'validation failed'}`);
        }
      }
      if (live === seeded) {
        try {
          await this.applyTransaction('fast-forward', target);
          return this.inspect('current', 'release fast-forwarded', 'fast-forwarded');
        } catch (err) {
          return this.inspect('error', `release fast-forward refused; previous product remains live: ${err instanceof Error ? err.message : 'validation failed'}`);
        }
      }
      const requested = await this.ref('requested');
      if (requested === target) {
        try {
          await this.applyTransaction('merge', target);
          return this.inspect('current', 'release merge applied', 'merged');
        } catch (err) {
          const conflict = err instanceof ConflictError;
          return this.inspect(conflict ? 'conflict' : 'error', `${conflict ? 'merge conflict; no live files changed: ' : 'merge validation refused; previous product remains live: '}${err instanceof Error ? err.message : 'failed'}`);
        }
      }
      return this.inspect('pending', 'new product release available; local product commits preserved');
    });
  }

  private async stage(base: string): Promise<{ dir: string; cleanup: () => Promise<void> }> {
    const root = path.join(this.dataDir, PRODUCT_STATE_DIR);
    fs.mkdirSync(root, { recursive: true });
    const dir = fs.mkdtempSync(path.join(root, 'stage-'));
    try { await this.g(['worktree', 'add', '--detach', dir, base]); }
    catch (err) { fs.rmSync(dir, { recursive: true, force: true }); throw err; }
    return { dir, cleanup: async () => {
      await this.gtry(['worktree', 'remove', '--force', dir]);
      fs.rmSync(dir, { recursive: true, force: true });
      await this.gtry(['worktree', 'prune']);
    } };
  }

  private async validateCandidate(dir: string): Promise<void> {
    if (this.validator) await this.validator(dir);
  }

  private async commitStage(dir: string, message: string): Promise<string> {
    await git(dir, ['add', '-A', '--', ...PRODUCT_PATHSPECS]);
    const status = await git(dir, ['status', '--porcelain', '--', ...PRODUCT_PATHSPECS]);
    if (!status.trim()) throw new Error('no product change to commit');
    const staged = await git(dir, ['diff', '--cached', '--name-only', '--', ...PRODUCT_PATHSPECS]);
    const bad = staged.split('\n').filter(Boolean).filter((p) => !isProductChangePath(p) && p !== 'root/AGENTS.md');
    if (bad.length) throw new Error(`change outside product allowlist refused: ${bad.slice(0, 3).join(', ')}`);
    await git(dir, ['commit', '-q', '-m', message]);
    return (await git(dir, ['rev-parse', 'HEAD'])).trim();
  }

  private async activate(commit: string): Promise<void> {
    const dirty = await this.dirtyPaths();
    if (dirty.length) throw new Error(`live product has uncommitted paths: ${dirty.slice(0, 3).join(', ')}`);
    await this.g(['reset', '--hard', '-q', commit]);
    if (this.onActivated) await this.onActivated();
  }

  private async setRef(name: string, commit: string | null): Promise<void> {
    if (commit) await this.g(['update-ref', `refs/ca2/${name}`, commit]);
    else await this.gtry(['update-ref', '-d', `refs/ca2/${name}`]);
  }

  private async applyTransaction(kind: 'fast-forward' | 'merge', target: string): Promise<void> {
    const staged = await this.stage('live');
    try {
      if (kind === 'fast-forward') {
        await git(staged.dir, ['merge', '--ff-only', '-q', target]);
      } else {
        const merged = await gitTry(staged.dir, ['merge', '--no-edit', target]);
        if (!merged.ok) {
          await gitTry(staged.dir, ['merge', '--abort']);
          throw new ConflictError(merged.out);
        }
      }
      const candidate = (await git(staged.dir, ['rev-parse', 'HEAD'])).trim();
      await this.validateCandidate(staged.dir);
      // A stage merge has the candidate as HEAD; promoting the exact
      // commit keeps both parents in real history. Refs settle before
      // the activation hook rescans modules.
      await this.activate(candidate);
      await this.setRef('seeded', target);
      await this.setRef('requested', null);
      await this.setRef('deferred', null);
      if (this.release && target === this.release.commit) this.persistInstalled(this.release);
    } finally {
      await staged.cleanup();
    }
  }

  /** Validated multi-file product change: one commit, one activation. */
  editChangeset(changes: SystemChange[], message: string): Promise<{ commit: string; files: string[] }> {
    return this.run(async () => {
      if (!this.hasRepo()) throw new Error('system layer is not bootstrapped');
      if (!Array.isArray(changes) || !changes.length) throw new Error('at least one product change is required');
      if (typeof message !== 'string' || !message.trim()) throw new Error('commit message is required');
      const normalized = changes.map((c) => {
        const rel = normalizeProductPath(c.path);
        if (!rel) throw new Error(`path outside the editable product layer: ${String(c.path)}`);
        if (typeof c.content !== 'string' && c.content !== null) throw new Error(`content for ${rel} must be text or null`);
        return { rel, content: c.content };
      });
      const staged = await this.stage('live');
      try {
        for (const c of normalized) {
          const full = path.resolve(staged.dir, c.rel);
          if (full !== path.resolve(staged.dir) && !full.startsWith(path.resolve(staged.dir) + path.sep)) throw new Error(`path escapes product root: ${c.rel}`);
          if (c.content === null) fs.rmSync(full, { recursive: true, force: true });
          else {
            fs.mkdirSync(path.dirname(full), { recursive: true });
            fs.writeFileSync(full, c.content, 'utf8');
          }
        }
        await this.validateCandidate(staged.dir);
        const commit = await this.commitStage(staged.dir, message);
        await this.activate(commit);
        return { commit: commit.slice(0, 8), files: normalized.map((c) => c.rel) };
      } finally {
        await staged.cleanup();
      }
    });
  }

  private async seededCommit(): Promise<string> {
    const seeded = await this.ref('seeded');
    if (!seeded) throw new Error('refs/ca2/seeded is missing');
    return seeded;
  }

  private restorePaths(dir: string, paths: string[], seeded: string): Promise<void> {
    return (async () => {
      await gitTry(dir, ['rm', '-r', '--ignore-unmatch', '-q', '--', ...paths]);
      await git(dir, ['checkout', seeded, '--', ...paths]);
    })();
  }

  resetModule(input: unknown): Promise<{ commit: string; path: string }> {
    return this.run(async () => {
      if (!this.hasRepo()) throw new Error('system layer is not bootstrapped');
      const rel = normalizeProductPath(input);
      if (!rel || !rel.startsWith('modules/_core/') || rel.split('/').length < 3) throw new Error('reset path must be one shipped module under modules/_core/<name>');
      const modulePath = rel.split('/').slice(0, 3).join('/');
      const seeded = await this.seededCommit();
      const staged = await this.stage('live');
      try {
        await this.restorePaths(staged.dir, [modulePath], seeded);
        await this.validateCandidate(staged.dir);
        const commit = await this.commitStage(staged.dir, `system: reset ${modulePath} to seeded`);
        await this.activate(commit);
        return { commit: commit.slice(0, 8), path: modulePath };
      } finally { await staged.cleanup(); }
    });
  }

  resetAllProduct(): Promise<{ commit: string }> {
    return this.run(async () => {
      if (!this.hasRepo()) throw new Error('system layer is not bootstrapped');
      const seeded = await this.seededCommit();
      const staged = await this.stage('live');
      try {
        await this.restorePaths(staged.dir, PRODUCT_PATHSPECS, seeded);
        await this.validateCandidate(staged.dir);
        const commit = await this.commitStage(staged.dir, 'system: restore all product trees to seeded');
        await this.activate(commit);
        return { commit: commit.slice(0, 8) };
      } finally { await staged.cleanup(); }
    });
  }

  /** Per-module or whole product reset from the offered release before an
   *  update is accepted. Replaces only the chosen module with the target. */
  takeShippedModule(input: unknown): Promise<{ commit: string; path: string }> {
    return this.run(async () => {
      if (!this.hasRepo()) throw new Error('system layer is not bootstrapped');
      const rel = normalizeProductPath(input);
      if (!rel || !rel.startsWith('modules/_core/') || rel.split('/').length < 3) throw new Error('path must be one shipped module under modules/_core/<name>');
      const modulePath = rel.split('/').slice(0, 3).join('/');
      const target = this.target;
      if (!target || target === (await this.ref('seeded'))) throw new Error('no offered release is staged');
      const staged = await this.stage('live');
      try {
        await this.restorePaths(staged.dir, [modulePath], target);
        await this.validateCandidate(staged.dir);
        const commit = await this.commitStage(staged.dir, `system: take shipped ${modulePath}`);
        await this.activate(commit);
        return { commit: commit.slice(0, 8), path: modulePath };
      } finally { await staged.cleanup(); }
    });
  }

  requestUpdate(): Promise<SystemStatus> {
    return this.run(async () => {
      if (!this.target) await this.fetchTarget();
      if (!this.target) throw new Error('no offered release is staged');
      if (this.target === (await this.ref('seeded'))) {
        const live = await this.rev('live');
        const seeded = await this.ref('seeded');
        if (live === seeded || (seeded && live && await this.isAncestor(seeded, live))) throw new Error('the product is already current');
      }
      await this.setRef('requested', this.target);
      await this.setRef('deferred', null);
      return this.inspect('requested', 'release accepted for the next start');
    });
  }

  deferUpdate(): Promise<SystemStatus> {
    return this.run(async () => {
      if (!this.target) await this.fetchTarget();
      if (!this.target) throw new Error('no offered release is staged');
      await this.setRef('deferred', this.target);
      await this.setRef('requested', null);
      return this.inspect('deferred', 'this release update is deferred');
    });
  }

  async diff(scope: 'release' | 'local', modulePath?: string): Promise<{ text: string; truncated: boolean; files: string[] } | null> {
    if (!this.hasRepo()) return null;
    const seeded = await this.ref('seeded');
    const to = scope === 'release' ? this.target : await this.rev('live');
    if (!seeded || !to) return null;
    const pathArgs: string[] = [];
    if (modulePath) {
      const p = normalizeProductPath(modulePath);
      if (!p) return null;
      pathArgs.push('--', p);
    } else pathArgs.push('--', ...PRODUCT_PATHSPECS);
    const r = await this.gtry(['diff', '--name-status', seeded, to, ...pathArgs]);
    if (!r.ok) return null;
    const d = await this.gtry(['diff', seeded, to, ...pathArgs]);
    const text = d.out;
    return { text: text.slice(0, 200_000), truncated: text.length > 200_000, files: r.out.split('\n').filter(Boolean).map((l) => l.split('\t').slice(1).join('\t')) };
  }

  /** Public product history only; refuses if any local commit touched a
   *  path outside the product allowlist. */
  async exportBundle(): Promise<Buffer> {
    if (!this.hasRepo()) throw new Error('system layer is not bootstrapped');
    const seeded = await this.ref('seeded');
    if (!seeded) throw new Error('system seeded ref missing');
    const names = await this.gtry(['log', '--name-only', '--pretty=format:', `${seeded}..live`]);
    const touched = [...new Set(names.out.split('\n').map((s) => s.trim()).filter(Boolean))];
    const bad = touched.filter((p) => !isProductChangePath(p) && p !== 'root/AGENTS.md');
    if (bad.length) throw new Error(`product export refused: local history touches non-product paths: ${bad.slice(0, 3).join(', ')}`);
    const stateRoot = path.join(this.dataDir, PRODUCT_STATE_DIR);
    fs.mkdirSync(stateRoot, { recursive: true });
    const tmp = path.join(stateRoot, `export-${process.pid}-${Date.now()}.bundle`);
    try {
      await this.g(['bundle', 'create', tmp, 'refs/heads/live', 'refs/ca2/seeded']);
      return fs.readFileSync(tmp);
    } finally { try { fs.unlinkSync(tmp); } catch { /* best effort */ } }
  }

  /** Product Time Travel: validate a historical tree or an inverse commit
   *  in a detached staging worktree before moving live. */
  timeTravelProduct(hash: string): Promise<{ head: string; preservedHead: string | null }> {
    return this.run(async () => {
      if (!this.hasRepo()) throw new Error('system layer is not bootstrapped');
      if (!/^[0-9a-f]{4,40}$/i.test(hash)) throw new Error('commit not found');
      const old = await this.rev('live');
      const resolved = await this.rev(hash);
      if (!resolved) throw new Error('commit not found');
      const staged = await this.stage(resolved);
      try {
        await this.validateCandidate(staged.dir);
        await this.activate(resolved);
        return { head: resolved, preservedHead: old };
      } finally { await staged.cleanup(); }
    });
  }

  revertProductCommit(hash: string): Promise<{ head: string }> {
    return this.run(async () => {
      if (!this.hasRepo()) throw new Error('system layer is not bootstrapped');
      if (!/^[0-9a-f]{4,40}$/i.test(hash)) throw new Error('commit not found');
      const staged = await this.stage('live');
      try {
        const r = await gitTry(staged.dir, ['revert', '--no-edit', hash]);
        if (!r.ok) { await gitTry(staged.dir, ['revert', '--abort']); throw new Error(r.out); }
        const candidate = (await git(staged.dir, ['rev-parse', 'HEAD'])).trim();
        await this.validateCandidate(staged.dir);
        await this.activate(candidate);
        return { head: candidate.slice(0, 8) };
      } finally { await staged.cleanup(); }
    });
  }

  lastStatus(): SystemStatus | null { return this.last; }
  offeredTarget(): string | null { return this.target; }
}

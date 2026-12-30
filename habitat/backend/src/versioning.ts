// Layer versioning — Time Travel's foundation. Two repositories share
// one serialized operation chain: private L2 at <dataDir> and product
// L1 at <dataDir>/system. Operations are namespaced by scope and never
// cross layers; product commits are awaited by system-layer.ts while
// private commits remain fire-and-forget and fail-isolated.
import * as fs from 'fs';
import * as path from 'path';
import { execFile } from 'child_process';
import { systemRootFor } from './files';

export const TRACKED_TREES = ['modules', 'spaces', 'memory', 'skills', 'starforge', 'dashboard', 'identity'];
export const PRODUCT_TRACKED_TREES = ['modules/_core', 'authoring', 'starter', 'root'];
export type VersionScope = 'private' | 'system';

function repoRoot(dataDir: string, scope: VersionScope): string {
  return scope === 'system' ? systemRootFor(dataDir) : dataDir;
}
function trackedTrees(scope: VersionScope): string[] {
  return scope === 'system' ? PRODUCT_TRACKED_TREES : TRACKED_TREES;
}

function git(cwd: string, args: string[]): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile('git', ['-C', cwd, ...args], { timeout: 30_000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ code: err ? 1 : 0, out: `${stdout}${stderr}` });
    });
  });
}

let chain: Promise<void> = Promise.resolve();
const readyDirs = new Set<string>();

function privateDiffPathspec(scope: VersionScope): string[] {
  const trees = trackedTrees(scope);
  return scope === 'private' ? [...trees, ':(exclude)modules/_core'] : trees;
}

// A private checkout can still contain legacy modules/_core or the old
// seeded authoring kit in old commits. Never let private Time Travel
// materialize product source or the retired kit into L2.
async function scrubLegacyPrivateProduct(dataDir: string, root: string, amend: boolean): Promise<void> {
  const legacy = [path.join(dataDir, 'modules', '_core'), path.join(dataDir, 'authoring')];
  const tracked = await git(root, ['ls-files', '--', 'modules/_core', 'authoring']);
  const present = legacy.some((dir) => fs.existsSync(dir));
  if (!present && !tracked.out.trim()) return;
  for (const dir of legacy) fs.rmSync(dir, { recursive: true, force: true });
  await git(root, ['rm', '--cached', '--ignore-unmatch', '-q', '-r', '--', 'modules/_core', 'authoring']);
  if (amend) await git(root, ['commit', '-q', '--amend', '--no-edit']);
}

async function ensureRepoNow(dataDir: string, scope: VersionScope = 'private'): Promise<void> {
  if (scope === 'system') return; // product repo is created only by verified bootstrap
  if (readyDirs.has(dataDir)) return;
  for (const tree of TRACKED_TREES) fs.mkdirSync(path.join(dataDir, tree), { recursive: true });
  if (!fs.existsSync(path.join(dataDir, '.git'))) {
    await git(dataDir, ['init', '-q']);
    await git(dataDir, ['config', 'user.name', 'Constellation Agent']);
    await git(dataDir, ['config', 'user.email', 'ca@localhost']);
    await git(dataDir, ['commit', '-q', '-m', 'private layer versioning begins', '--allow-empty']);
  }
  readyDirs.add(dataDir);
}

export interface VersionLogEntry { hash: string; ts: number; subject: string }

export async function readVersionLog(dataDir: string, limit = 20, scope: VersionScope = 'private'): Promise<VersionLogEntry[]> {
  const root = repoRoot(dataDir, scope);
  if (!fs.existsSync(path.join(root, '.git'))) return [];
  const { code, out } = await git(root, ['log', `--format=%H%x1f%ct%x1f%s`, '-n', String(Math.max(1, Math.min(limit, 200)))]);
  if (code !== 0) return [];
  return out.split('\n').filter(Boolean).map((line) => {
    const [hash, ts, subject] = line.split('\x1f');
    return { hash: (hash || '').slice(0, 8), ts: Number(ts) * 1000, subject: subject || '' };
  });
}

export async function readFileHistory(dataDir: string, relPath: string, limit = 50, scope?: VersionScope): Promise<VersionLogEntry[]> {
  const clean = relPath.replace(/^\/+/, '').replace(/^L1\//, '');
  const resolvedScope: VersionScope = scope ?? (clean === 'modules/_core' || clean.startsWith('modules/_core/') || clean.startsWith('authoring/') || clean.startsWith('starter/') || clean === 'root/AGENTS.md' ? 'system' : 'private');
  if (!isTrackedPath(relPath.replace(/\\/g, '/'), resolvedScope)) return [];
  const root = repoRoot(dataDir, resolvedScope);
  if (!fs.existsSync(path.join(root, '.git'))) return [];
  const { code, out } = await git(root, ['log', '--format=%H%x1f%ct%x1f%s', '-n', String(Math.max(1, Math.min(limit, 200))), '--', clean]);
  if (code !== 0) return [];
  return out.split('\n').filter(Boolean).map((line) => {
    const [hash, ts, subject] = line.split('\x1f');
    return { hash: (hash || '').slice(0, 8), ts: Number(ts) * 1000, subject: subject || '' };
  });
}

export interface CommitDetail { hash: string; subject: string; files: string[]; diff: string }

export async function readCommit(dataDir: string, hash: string, scope: VersionScope = 'private'): Promise<CommitDetail | null> {
  if (!/^[0-9a-f]{4,40}$/i.test(hash)) return null;
  const root = repoRoot(dataDir, scope);
  if (!fs.existsSync(path.join(root, '.git'))) return null;
  const meta = await git(root, ['show', '--format=%H%x1f%s', '--name-only', '--no-renames', hash]);
  if (meta.code !== 0) return null;
  const lines = meta.out.split('\n');
  const [fullHash, subject] = (lines[0] || '').split('\x1f');
  const files = lines.slice(1).map((l) => l.trim()).filter(Boolean);
  const diffRes = await git(root, ['show', '--format=', '--no-renames', hash]);
  const diff = diffRes.code === 0 ? diffRes.out.slice(0, 60_000) : '';
  return { hash: (fullHash || hash).slice(0, 8), subject: subject || '', files, diff };
}

export function ensureRepo(dataDir: string): Promise<void> {
  chain = chain.then(() => ensureRepoNow(dataDir)).catch((e) => console.error('versioning ensure failed:', e));
  return chain;
}

export function isTrackedPath(relPath: string, scope: VersionScope = 'private'): boolean {
  const clean = relPath.replace(/^\/+/, '').replace(/^L1\//, '').replace(/^L2\//, '');
  if (scope === 'private' && (clean === 'modules/_core' || clean.startsWith('modules/_core/'))) return false;
  return trackedTrees(scope).some((t) => clean === t || clean.startsWith(t + '/'));
}

export function noteChange(dataDir: string, relPath: string, what: string): void {
  if (!isTrackedPath(relPath, 'private')) return;
  chain = chain
    .then(async () => {
      await ensureRepoNow(dataDir);
      await git(dataDir, ['add', '--', ...TRACKED_TREES]);
      const status = await git(dataDir, ['status', '--porcelain', '--', ...TRACKED_TREES]);
      if (!status.out.trim()) return;
      const commit = await git(dataDir, ['commit', '-q', '-m', `${what}: ${relPath.replace(/^\/+/, '')}`]);
      if (commit.code !== 0) console.error('versioning commit failed:', commit.out.trim());
    })
    .catch((e) => console.error('versioning failed:', e));
}

export function flushVersioning(): Promise<void> { return chain; }

export interface VersionFileChange { status: 'A' | 'M' | 'D'; path: string }
export interface VersionLogEntryDetailed extends VersionLogEntry { files: VersionFileChange[]; scope: VersionScope }

const HASH_RE = /^[0-9a-f]{4,40}$/i;

function parseNameStatus(text: string): VersionFileChange[] {
  const files: VersionFileChange[] = [];
  for (const line of text.split('\n')) {
    const m = /^([AMD])\t(.+)$/.exec(line.trim());
    if (m) files.push({ status: m[1] as 'A' | 'M' | 'D', path: m[2] });
  }
  return files;
}

export async function readVersionLogDetailed(dataDir: string, limit = 100, scope: VersionScope = 'private'): Promise<VersionLogEntryDetailed[]> {
  const root = repoRoot(dataDir, scope);
  if (!fs.existsSync(path.join(root, '.git'))) return [];
  const { code, out } = await git(root, ['log', `--format=§%H%x1f%ct%x1f%s`, '--name-status', '-n', String(Math.max(1, Math.min(limit, 200)))]);
  if (code !== 0) return [];
  const entries: VersionLogEntryDetailed[] = [];
  for (const block of out.split('§').filter(Boolean)) {
    const nl = block.indexOf('\n');
    const head = nl >= 0 ? block.slice(0, nl) : block;
    const rest = nl >= 0 ? block.slice(nl + 1) : '';
    const [hash, ts, subject] = head.split('\x1f');
    if (!hash) continue;
    entries.push({ hash: hash.slice(0, 8), ts: Number(ts) * 1000, subject: subject || '', files: parseNameStatus(rest), scope });
  }
  return entries;
}

export interface OperationPreview { files: VersionFileChange[]; diff: string; diffTruncated: boolean }
const DIFF_CAP = 200_000;

export async function previewTravel(dataDir: string, hash: string, scope: VersionScope = 'private'): Promise<OperationPreview | null> {
  if (!HASH_RE.test(hash)) return null;
  const root = repoRoot(dataDir, scope);
  if (!fs.existsSync(path.join(root, '.git'))) return null;
  const names = await git(root, ['diff', '--name-status', 'HEAD', hash]);
  if (names.code !== 0) return null;
  const diff = await git(root, ['diff', 'HEAD', hash, '--', ...privateDiffPathspec(scope)]);
  const text = diff.out;
  return { files: parseNameStatus(names.out).filter((f) => isTrackedPath(f.path, scope)), diff: text.slice(0, DIFF_CAP), diffTruncated: text.length > DIFF_CAP };
}

export async function previewRevert(dataDir: string, hash: string, scope: VersionScope = 'private'): Promise<OperationPreview | null> {
  if (!HASH_RE.test(hash)) return null;
  const root = repoRoot(dataDir, scope);
  if (!fs.existsSync(path.join(root, '.git'))) return null;
  const show = await git(root, ['show', '--name-status', '--format=', hash]);
  if (show.code !== 0) return null;
  const diff = await git(root, ['show', '--format=', hash, '--', ...privateDiffPathspec(scope)]);
  const text = diff.out;
  return { files: parseNameStatus(show.out).filter((f) => isTrackedPath(f.path, scope)), diff: text.slice(0, DIFF_CAP), diffTruncated: text.length > DIFF_CAP };
}

export type TravelResult = { ok: true; head: string; preservedHead: string | null } | { ok: false; error: string };

export function travelTo(dataDir: string, hash: string, scope: VersionScope = 'private'): Promise<TravelResult> {
  if (!HASH_RE.test(hash)) return Promise.resolve({ ok: false, error: 'invalid commit hash' });
  const root = repoRoot(dataDir, scope);
  const run = chain.then(async (): Promise<TravelResult> => {
    if (!fs.existsSync(path.join(root, '.git'))) return { ok: false, error: 'repository not initialized' };
    await ensureRepoNow(dataDir, scope);
    const target = await git(root, ['rev-parse', '--verify', `${hash}^{commit}`]);
    if (target.code !== 0) return { ok: false, error: 'commit not found' };
    const targetHash = target.out.trim();
    const head = await git(root, ['rev-parse', 'HEAD']);
    const headHash = head.out.trim();
    if (headHash === targetHash) return { ok: true, head: targetHash.slice(0, 8), preservedHead: null };
    await git(root, ['add', '--', ...trackedTrees(scope)]);
    const status = await git(root, ['status', '--porcelain', '--', ...trackedTrees(scope)]);
    if (status.out.trim()) {
      const commit = await git(root, ['commit', '-q', '-m', 'time travel: preserve pending changes before travel']);
      if (commit.code !== 0) return { ok: false, error: 'could not preserve pending changes' };
    }
    const nowHead = (await git(root, ['rev-parse', 'HEAD'])).out.trim();
    fs.writeFileSync(path.join(root, '.git', 'ca2-preserved-head'), `${nowHead}\n`, 'utf8');
    const reset = await git(root, ['reset', '--hard', '-q', targetHash]);
    if (reset.code !== 0) return { ok: false, error: `travel failed: ${reset.out.trim().slice(0, 200)}` };
    if (scope === 'private') await scrubLegacyPrivateProduct(dataDir, root, false);
    return { ok: true, head: targetHash.slice(0, 8), preservedHead: nowHead.slice(0, 8) };
  });
  chain = run.then(() => undefined, () => undefined);
  return run;
}

export type RevertResult = { ok: true; head: string } | { ok: false; error: string };

export function revertCommit(dataDir: string, hash: string, scope: VersionScope = 'private'): Promise<RevertResult> {
  if (!HASH_RE.test(hash)) return Promise.resolve({ ok: false, error: 'invalid commit hash' });
  const root = repoRoot(dataDir, scope);
  const run = chain.then(async (): Promise<RevertResult> => {
    if (!fs.existsSync(path.join(root, '.git'))) return { ok: false, error: 'repository not initialized' };
    await ensureRepoNow(dataDir, scope);
    const target = await git(root, ['rev-parse', '--verify', `${hash}^{commit}`]);
    if (target.code !== 0) return { ok: false, error: 'commit not found' };
    const attempt = await git(root, ['revert', '--no-edit', target.out.trim()]);
    if (attempt.code !== 0) {
      await git(root, ['revert', '--abort']);
      const summary = attempt.out.split('\n').filter((l) => /conflict|error|fatal/i.test(l)).slice(0, 3).join(' ');
      return { ok: false, error: summary || 'revert failed and was aborted cleanly' };
    }
    if (scope === 'private') await scrubLegacyPrivateProduct(dataDir, root, true);
    const head = await git(root, ['rev-parse', 'HEAD']);
    return { ok: true, head: head.out.trim().slice(0, 8) };
  });
  chain = run.then(() => undefined, () => undefined);
  return run;
}

export async function readAllVersionLog(dataDir: string, limit = 100): Promise<(VersionLogEntryDetailed & { layerLabel: string })[]> {
  const [product, priv] = await Promise.all([
    readVersionLogDetailed(dataDir, limit, 'system'),
    readVersionLogDetailed(dataDir, limit, 'private'),
  ]);
  return [...product.map((e) => ({ ...e, layerLabel: 'System' })), ...priv.map((e) => ({ ...e, layerLabel: 'Private' }))]
    .sort((a, b) => b.ts - a.ts).slice(0, limit);
}

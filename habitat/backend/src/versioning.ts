// Writable-layer versioning — Time Travel's foundation (Phase 2B Step 1).
// The writable layer's module and space trees (L2 `modules/` and `spaces/`)
// live in ONE git repository rooted at L2, so every change the agent or the
// loader makes to them is a commit: self-modification is versioned by
// default, and any state can be rolled back. Only those two trees are ever
// staged — engine state (sessions, trail, workspaces) is not user content
// and never enters the history.
//
// Commits are fire-and-forget: a serialized background chain that a turn
// never waits on, and a git failure is logged, never thrown into a turn
// (fail-isolated, the same rule hooks live by).
import * as fs from 'fs';
import * as path from 'path';
import { execFile } from 'child_process';

export const TRACKED_TREES = ['modules', 'spaces', 'memory', 'skills', 'starforge'];

function git(l2Dir: string, args: string[]): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile('git', ['-C', l2Dir, ...args], { timeout: 30_000 }, (err, stdout, stderr) => {
      resolve({ code: err ? 1 : 0, out: `${stdout}${stderr}` });
    });
  });
}

let chain: Promise<void> = Promise.resolve();
const readyDirs = new Set<string>();

async function ensureRepoNow(l2Dir: string): Promise<void> {
  if (readyDirs.has(l2Dir)) return;
  for (const tree of TRACKED_TREES) fs.mkdirSync(path.join(l2Dir, tree), { recursive: true });
  if (!fs.existsSync(path.join(l2Dir, '.git'))) {
    await git(l2Dir, ['init', '-q']);
    await git(l2Dir, ['config', 'user.name', 'Constellation Agent']);
    await git(l2Dir, ['config', 'user.email', 'ca@localhost']);
    // The initial commit is deliberately EMPTY — never sweep pending
    // content into it. The change that triggered repo birth gets its own
    // commit from noteChange, with its own message (caught live in the
    // Phase 2B Step 1 verification: a first write landed inside "begins").
    await git(l2Dir, ['commit', '-q', '-m', 'writable layer versioning begins', '--allow-empty']);
  }
  readyDirs.add(l2Dir);
}

export interface VersionLogEntry { hash: string; ts: number; subject: string }

/** Recent commits over the tracked trees (newest first). Read-only;
 *  an absent repo reads as an empty history, never an error. */
export async function readVersionLog(l2Dir: string, limit = 20): Promise<VersionLogEntry[]> {
  if (!fs.existsSync(path.join(l2Dir, '.git'))) return [];
  const { code, out } = await git(l2Dir, ['log', `--format=%H%x1f%ct%x1f%s`, '-n', String(Math.max(1, Math.min(limit, 200)))]);
  if (code !== 0) return [];
  return out.split('\n').filter(Boolean).map((line) => {
    const [hash, ts, subject] = line.split('\x1f');
    return { hash: (hash || '').slice(0, 8), ts: Number(ts) * 1000, subject: subject || '' };
  });
}

/** Commits touching one tracked file (newest first). The path must
 *  live under a tracked tree or the answer is empty. */
export async function readFileHistory(l2Dir: string, relPath: string, limit = 50): Promise<VersionLogEntry[]> {
  if (!isTrackedPath(relPath.replace(/\\/g, '/'))) return [];
  if (!fs.existsSync(path.join(l2Dir, '.git'))) return [];
  const { code, out } = await git(l2Dir, ['log', '--format=%H%x1f%ct%x1f%s', '-n', String(Math.max(1, Math.min(limit, 200))), '--', relPath]);
  if (code !== 0) return [];
  return out.split('\n').filter(Boolean).map((line) => {
    const [hash, ts, subject] = line.split('\x1f');
    return { hash: (hash || '').slice(0, 8), ts: Number(ts) * 1000, subject: subject || '' };
  });
}

export interface CommitDetail { hash: string; subject: string; files: string[]; diff: string }

/** One commit in full: its subject, the files it touched, and its diff
 *  (capped — the page shows history, not archives). */
export async function readCommit(l2Dir: string, hash: string): Promise<CommitDetail | null> {
  if (!/^[0-9a-f]{4,40}$/i.test(hash)) return null;
  if (!fs.existsSync(path.join(l2Dir, '.git'))) return null;
  const meta = await git(l2Dir, ['show', '--format=%H%x1f%s', '--name-only', '--no-renames', hash]);
  if (meta.code !== 0) return null;
  const lines = meta.out.split('\n');
  const [fullHash, subject] = (lines[0] || '').split('\x1f');
  const files = lines.slice(1).map((l) => l.trim()).filter(Boolean);
  const diffRes = await git(l2Dir, ['show', '--format=', '--no-renames', hash]);
  const diff = diffRes.code === 0 ? diffRes.out.slice(0, 60_000) : '';
  return { hash: (fullHash || hash).slice(0, 8), subject: subject || '', files, diff };
}

/** Idempotent: create the repo (and the tracked trees) if they don't exist. */
export function ensureRepo(l2Dir: string): Promise<void> {
  chain = chain.then(() => ensureRepoNow(l2Dir)).catch((e) => console.error('versioning ensure failed:', e));
  return chain;
}

/** True when a workspace-relative path falls inside a tracked tree. */
export function isTrackedPath(relPath: string): boolean {
  const clean = relPath.replace(/^\/+/, '');
  return TRACKED_TREES.some((t) => clean === t || clean.startsWith(t + '/'));
}

/** Record a change inside a tracked tree. No-ops for paths outside them.
 *  Serialized and asynchronous — callers never wait and never see errors. */
export function noteChange(l2Dir: string, relPath: string, what: string): void {
  if (!isTrackedPath(relPath)) return;
  chain = chain
    .then(async () => {
      await ensureRepoNow(l2Dir);
      await git(l2Dir, ['add', '--', ...TRACKED_TREES]);
      const status = await git(l2Dir, ['status', '--porcelain', '--', ...TRACKED_TREES]);
      if (!status.out.trim()) return; // nothing actually changed
      const commit = await git(l2Dir, ['commit', '-q', '-m', `${what}: ${relPath.replace(/^\/+/, '')}`]);
      if (commit.code !== 0) console.error('versioning commit failed:', commit.out.trim());
    })
    .catch((e) => console.error('versioning failed:', e));
}

/** Test hook: resolves when every queued versioning operation has settled. */
export function flushVersioning(): Promise<void> {
  return chain;
}

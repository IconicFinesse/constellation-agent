// Writable-layer versioning — Time Travel's foundation (Phase 2B Step 1).
// The writable layer's module and space trees (L1 `modules/` and `spaces/`)
// live in ONE git repository rooted at L1, so every change the agent or the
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

export const TRACKED_TREES = ['modules', 'spaces', 'memory', 'skills', 'starforge', 'dashboard'];

function git(dataDir: string, args: string[]): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile('git', ['-C', dataDir, ...args], { timeout: 30_000 }, (err, stdout, stderr) => {
      resolve({ code: err ? 1 : 0, out: `${stdout}${stderr}` });
    });
  });
}

let chain: Promise<void> = Promise.resolve();
const readyDirs = new Set<string>();

async function ensureRepoNow(dataDir: string): Promise<void> {
  if (readyDirs.has(dataDir)) return;
  for (const tree of TRACKED_TREES) fs.mkdirSync(path.join(dataDir, tree), { recursive: true });
  if (!fs.existsSync(path.join(dataDir, '.git'))) {
    await git(dataDir, ['init', '-q']);
    await git(dataDir, ['config', 'user.name', 'Constellation Agent']);
    await git(dataDir, ['config', 'user.email', 'ca@localhost']);
    // The initial commit is deliberately EMPTY — never sweep pending
    // content into it. The change that triggered repo birth gets its own
    // commit from noteChange, with its own message (caught live in the
    // Phase 2B Step 1 verification: a first write landed inside "begins").
    await git(dataDir, ['commit', '-q', '-m', 'writable layer versioning begins', '--allow-empty']);
  }
  readyDirs.add(dataDir);
}

export interface VersionLogEntry { hash: string; ts: number; subject: string }

/** Recent commits over the tracked trees (newest first). Read-only;
 *  an absent repo reads as an empty history, never an error. */
export async function readVersionLog(dataDir: string, limit = 20): Promise<VersionLogEntry[]> {
  if (!fs.existsSync(path.join(dataDir, '.git'))) return [];
  const { code, out } = await git(dataDir, ['log', `--format=%H%x1f%ct%x1f%s`, '-n', String(Math.max(1, Math.min(limit, 200)))]);
  if (code !== 0) return [];
  return out.split('\n').filter(Boolean).map((line) => {
    const [hash, ts, subject] = line.split('\x1f');
    return { hash: (hash || '').slice(0, 8), ts: Number(ts) * 1000, subject: subject || '' };
  });
}

/** Commits touching one tracked file (newest first). The path must
 *  live under a tracked tree or the answer is empty. */
export async function readFileHistory(dataDir: string, relPath: string, limit = 50): Promise<VersionLogEntry[]> {
  if (!isTrackedPath(relPath.replace(/\\/g, '/'))) return [];
  if (!fs.existsSync(path.join(dataDir, '.git'))) return [];
  const { code, out } = await git(dataDir, ['log', '--format=%H%x1f%ct%x1f%s', '-n', String(Math.max(1, Math.min(limit, 200))), '--', relPath]);
  if (code !== 0) return [];
  return out.split('\n').filter(Boolean).map((line) => {
    const [hash, ts, subject] = line.split('\x1f');
    return { hash: (hash || '').slice(0, 8), ts: Number(ts) * 1000, subject: subject || '' };
  });
}

export interface CommitDetail { hash: string; subject: string; files: string[]; diff: string }

/** One commit in full: its subject, the files it touched, and its diff
 *  (capped — the page shows history, not archives). */
export async function readCommit(dataDir: string, hash: string): Promise<CommitDetail | null> {
  if (!/^[0-9a-f]{4,40}$/i.test(hash)) return null;
  if (!fs.existsSync(path.join(dataDir, '.git'))) return null;
  const meta = await git(dataDir, ['show', '--format=%H%x1f%s', '--name-only', '--no-renames', hash]);
  if (meta.code !== 0) return null;
  const lines = meta.out.split('\n');
  const [fullHash, subject] = (lines[0] || '').split('\x1f');
  const files = lines.slice(1).map((l) => l.trim()).filter(Boolean);
  const diffRes = await git(dataDir, ['show', '--format=', '--no-renames', hash]);
  const diff = diffRes.code === 0 ? diffRes.out.slice(0, 60_000) : '';
  return { hash: (fullHash || hash).slice(0, 8), subject: subject || '', files, diff };
}

/** Idempotent: create the repo (and the tracked trees) if they don't exist. */
export function ensureRepo(dataDir: string): Promise<void> {
  chain = chain.then(() => ensureRepoNow(dataDir)).catch((e) => console.error('versioning ensure failed:', e));
  return chain;
}

/** True when a workspace-relative path falls inside a tracked tree. */
export function isTrackedPath(relPath: string): boolean {
  const clean = relPath.replace(/^\/+/, '');
  return TRACKED_TREES.some((t) => clean === t || clean.startsWith(t + '/'));
}

/** Record a change inside a tracked tree. No-ops for paths outside them.
 *  Serialized and asynchronous — callers never wait and never see errors. */
export function noteChange(dataDir: string, relPath: string, what: string): void {
  if (!isTrackedPath(relPath)) return;
  chain = chain
    .then(async () => {
      await ensureRepoNow(dataDir);
      await git(dataDir, ['add', '--', ...TRACKED_TREES]);
      const status = await git(dataDir, ['status', '--porcelain', '--', ...TRACKED_TREES]);
      if (!status.out.trim()) return; // nothing actually changed
      const commit = await git(dataDir, ['commit', '-q', '-m', `${what}: ${relPath.replace(/^\/+/, '')}`]);
      if (commit.code !== 0) console.error('versioning commit failed:', commit.out.trim());
    })
    .catch((e) => console.error('versioning failed:', e));
}

/** Test hook: resolves when every queued versioning operation has settled. */
export function flushVersioning(): Promise<void> {
  return chain;
}

// ---------------------------------------------------------------------
// Time Travel operations (Fidelity Step 7, D-F-2): the detailed log
// (files per commit), operation previews, travel (hard reset with the
// old head preserved), and revert (a new commit with inverse changes).
// These are admin actions — Brauk's hands in the UI — executed by the
// backend, and travel/revert serialize through the same chain as the
// background commits so nothing races the record.
// ---------------------------------------------------------------------

export interface VersionFileChange { status: 'A' | 'M' | 'D'; path: string }
export interface VersionLogEntryDetailed extends VersionLogEntry { files: VersionFileChange[] }

const HASH_RE = /^[0-9a-f]{4,40}$/i;

function parseNameStatus(text: string): VersionFileChange[] {
  const files: VersionFileChange[] = [];
  for (const line of text.split('\n')) {
    const m = /^([AMD])\t(.+)$/.exec(line.trim());
    if (m) files.push({ status: m[1] as 'A' | 'M' | 'D', path: m[2] });
  }
  return files;
}

/** Recent commits with the files each one changed (one git call). */
export async function readVersionLogDetailed(dataDir: string, limit = 100): Promise<VersionLogEntryDetailed[]> {
  if (!fs.existsSync(path.join(dataDir, '.git'))) return [];
  const { code, out } = await git(dataDir, ['log', `--format=§%H%x1f%ct%x1f%s`, '--name-status', '-n', String(Math.max(1, Math.min(limit, 200)))]);
  if (code !== 0) return [];
  const entries: VersionLogEntryDetailed[] = [];
  for (const block of out.split('§').filter(Boolean)) {
    const nl = block.indexOf('\n');
    const head = nl >= 0 ? block.slice(0, nl) : block;
    const rest = nl >= 0 ? block.slice(nl + 1) : '';
    const [hash, ts, subject] = head.split('\x1f');
    if (!hash) continue;
    entries.push({ hash: hash.slice(0, 8), ts: Number(ts) * 1000, subject: subject || '', files: parseNameStatus(rest) });
  }
  return entries;
}

export interface OperationPreview { files: VersionFileChange[]; diff: string; diffTruncated: boolean }

const DIFF_CAP = 200_000;

/** What travelling from HEAD to `hash` would change. */
export async function previewTravel(dataDir: string, hash: string): Promise<OperationPreview | null> {
  if (!HASH_RE.test(hash)) return null;
  const names = await git(dataDir, ['diff', '--name-status', 'HEAD', hash]);
  if (names.code !== 0) return null;
  const diff = await git(dataDir, ['diff', 'HEAD', hash, '--', ...TRACKED_TREES]);
  const text = diff.out;
  return { files: parseNameStatus(names.out), diff: text.slice(0, DIFF_CAP), diffTruncated: text.length > DIFF_CAP };
}

/** What reverting `hash` would undo (the commit's own change, inverted
 *  in effect — shown as the commit's diff for review). */
export async function previewRevert(dataDir: string, hash: string): Promise<OperationPreview | null> {
  if (!HASH_RE.test(hash)) return null;
  const show = await git(dataDir, ['show', '--name-status', '--format=', hash]);
  if (show.code !== 0) return null;
  const diff = await git(dataDir, ['show', '--format=', hash]);
  const text = diff.out;
  return { files: parseNameStatus(show.out), diff: text.slice(0, DIFF_CAP), diffTruncated: text.length > DIFF_CAP };
}

export type TravelResult = { ok: true; head: string; preservedHead: string | null } | { ok: false; error: string };

/** Hard-reset the tracked trees' history point to `hash`. The head
 *  being left is preserved in `.git/ca2-preserved-head` so forward
 *  travel stays possible, and the reset is serialized with the
 *  background commit chain (pending changes flush first). */
export function travelTo(dataDir: string, hash: string): Promise<TravelResult> {
  if (!HASH_RE.test(hash)) return Promise.resolve({ ok: false, error: 'invalid commit hash' });
  const run = chain.then(async (): Promise<TravelResult> => {
    await ensureRepoNow(dataDir);
    const target = await git(dataDir, ['rev-parse', '--verify', `${hash}^{commit}`]);
    if (target.code !== 0) return { ok: false, error: 'commit not found' };
    const targetHash = target.out.trim();
    const head = await git(dataDir, ['rev-parse', 'HEAD']);
    const headHash = head.out.trim();
    if (headHash === targetHash) return { ok: true, head: targetHash.slice(0, 8), preservedHead: null };
    // Stage any pending tracked changes into their own commit first —
    // a hard reset must never silently eat uncommitted work.
    await git(dataDir, ['add', '--', ...TRACKED_TREES]);
    const status = await git(dataDir, ['status', '--porcelain', '--', ...TRACKED_TREES]);
    if (status.out.trim()) {
      const commit = await git(dataDir, ['commit', '-q', '-m', 'time travel: preserve pending changes before travel']);
      if (commit.code !== 0) return { ok: false, error: 'could not preserve pending changes' };
    }
    const nowHead = (await git(dataDir, ['rev-parse', 'HEAD'])).out.trim();
    fs.writeFileSync(path.join(dataDir, '.git', 'ca2-preserved-head'), `${nowHead}\n`, 'utf8');
    const reset = await git(dataDir, ['reset', '--hard', '-q', targetHash]);
    if (reset.code !== 0) return { ok: false, error: `travel failed: ${reset.out.trim().slice(0, 200)}` };
    return { ok: true, head: targetHash.slice(0, 8), preservedHead: nowHead.slice(0, 8) };
  });
  chain = run.then(() => undefined, () => undefined);
  return run;
}

export type RevertResult = { ok: true; head: string } | { ok: false; error: string };

/** Undo a commit as a NEW history point (v1's revert contract).
 *  Conflicts abort the attempt and surface git's summary. */
export function revertCommit(dataDir: string, hash: string): Promise<RevertResult> {
  if (!HASH_RE.test(hash)) return Promise.resolve({ ok: false, error: 'invalid commit hash' });
  const run = chain.then(async (): Promise<RevertResult> => {
    await ensureRepoNow(dataDir);
    const target = await git(dataDir, ['rev-parse', '--verify', `${hash}^{commit}`]);
    if (target.code !== 0) return { ok: false, error: 'commit not found' };
    const attempt = await git(dataDir, ['revert', '--no-edit', target.out.trim()]);
    if (attempt.code !== 0) {
      await git(dataDir, ['revert', '--abort']);
      const summary = attempt.out.split('\n').filter((l) => /conflict|error|fatal/i.test(l)).slice(0, 3).join(' ');
      return { ok: false, error: summary || 'revert failed and was aborted cleanly' };
    }
    const head = await git(dataDir, ['rev-parse', 'HEAD']);
    return { ok: true, head: head.out.trim().slice(0, 8) };
  });
  chain = run.then(() => undefined, () => undefined);
  return run;
}

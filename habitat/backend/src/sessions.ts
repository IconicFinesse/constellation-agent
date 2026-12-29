// Durable sessions in L1. A session is its history file; writes are atomic
// (tmp + rename in the same directory). History is saved BEFORE the model
// call as well as after the reply — a turn interrupted anywhere resumes
// from a truthful record, never from a UI's memory of it.
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { ChatMessage } from './prefix';
import type { ContinuityState } from './continuity';

/** Compaction (0.86.0): a stored digest covering the first
 *  `coversUntil` history messages. The full history stays in the
 *  record beneath it — the marker is an overlay the materialization
 *  applies when assembling a call, never a deletion.
 *
 *  God-thread v1 (0.102.0): a typed marker keeps the reducer state as the
 *  authored overlay and `digest` as its deterministically rendered cache.
 *  The cached string is also what an older 0.101 image can safely apply
 *  after an image rollback; new builds always re-render from `state`. */
export interface CompactionMarker {
  digest: string;
  coversUntil: number;
  createdAt: number;
  format?: 'god-thread-v1';
  state?: ContinuityState;
  /** A pre-v1 prose digest carried verbatim during the first typed
   *  migration; never regenerated or edited by the typed compactor. */
  legacyDigest?: string;
  /** Mirror of `state.revision` kept at the marker level for linear
   *  readers and fence diagnostics; the typed state stays authoritative. */
  revision?: number;
  sourceHash?: string;
  compactorModel?: string;
}

export interface Session {
  id: string;
  createdTs: number;
  history: ChatMessage[];
  /** Compaction calibration: the provider's reported prompt tokens
   *  for the most recent call, and the engine's own estimate for that
   *  same call — their ratio calibrates the next estimate. */
  lastPromptTokens?: number | null;
  lastPromptEstimate?: number | null;
  compactions?: CompactionMarker[];
}

function sessionsDir(dataDir: string): string {
  const dir = path.join(dataDir, 'sessions');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function fileFor(dataDir: string, id: string): string {
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error('invalid session id');
  return path.join(sessionsDir(dataDir), `${id}.json`);
}

export function newSessionId(): string {
  return `s-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
}

export function loadSession(dataDir: string, id: string): Session {
  try {
    return JSON.parse(fs.readFileSync(fileFor(dataDir, id), 'utf8')) as Session;
  } catch {
    return { id, createdTs: Date.now(), history: [] };
  }
}

export function saveSession(dataDir: string, session: Session): void {
  const file = fileFor(dataDir, session.id);
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(session));
  fs.renameSync(tmp, file);
}

// Async writes (0.97.0): a session JSON can grow to megabytes, and the
// synchronous rewrite blocked the one event loop that also serves SSE.
// The payload is serialized at call time (a later mutation cannot leak
// into an earlier write), written with fs.promises + tmp/rename, and
// serialized per file through a promise chain — a second save never
// overtakes the first, and a failed write never poisons the chain.
const writeChains = new Map<string, Promise<void>>();

function enqueueFileWrite(file: string, payload: string): Promise<void> {
  const run = async (): Promise<void> => {
    const tmp = file + '.tmp';
    await fs.promises.writeFile(tmp, payload);
    await fs.promises.rename(tmp, file);
  };
  const prev = writeChains.get(file) ?? Promise.resolve();
  const next = prev.then(run, run);
  const tail = next.catch(() => {});
  writeChains.set(file, tail);
  void tail.then(() => { if (writeChains.get(file) === tail) writeChains.delete(file); });
  return next;
}

/** Async session save — same durability contract (await it before the
 *  model call) without holding the event loop. */
export function saveSessionAsync(dataDir: string, session: Session): Promise<void> {
  return enqueueFileWrite(fileFor(dataDir, session.id), JSON.stringify(session));
}

export function listSessions(dataDir: string): string[] {
  return fs.readdirSync(sessionsDir(dataDir))
    .filter((f) => f.endsWith('.json') && !f.endsWith('.prompt.json'))
    .map((f) => f.slice(0, -5));
}

/** Prompt inspection (Fidelity Step 12): the assembled prompt of a
 *  session's most recent turn, captured by the engine at the first
 *  model call — section by section, with the text itself, so the
 *  admin can see exactly what the model was shown. One snapshot per
 *  session (overwritten each turn), stored beside the session. */
export interface PromptSection { name: string; chars: number; tokens: number; text: string }
export interface PromptSnapshot {
  ts: number;
  turnId: string;
  model: string;
  prefixDigest: string;
  totalTokens: number;
  sections: PromptSection[];
}

function promptFileFor(dataDir: string, id: string): string {
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error('invalid session id');
  return path.join(sessionsDir(dataDir), `${id}.prompt.json`);
}

export function savePromptSnapshot(dataDir: string, sessionId: string, snapshot: PromptSnapshot): void {
  const file = promptFileFor(dataDir, sessionId);
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(snapshot));
  fs.renameSync(tmp, file);
}

/** Async prompt-snapshot save (0.97.0) — same per-file serialization. */
export function savePromptSnapshotAsync(dataDir: string, sessionId: string, snapshot: PromptSnapshot): Promise<void> {
  return enqueueFileWrite(promptFileFor(dataDir, sessionId), JSON.stringify(snapshot));
}

export function loadPromptSnapshot(dataDir: string, sessionId: string): PromptSnapshot | null {
  try {
    return JSON.parse(fs.readFileSync(promptFileFor(dataDir, sessionId), 'utf8')) as PromptSnapshot;
  } catch {
    return null;
  }
}

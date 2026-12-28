// Durable sessions in L1. A session is its history file; writes are atomic
// (tmp + rename in the same directory). History is saved BEFORE the model
// call as well as after the reply — a turn interrupted anywhere resumes
// from a truthful record, never from a UI's memory of it.
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { ChatMessage } from './prefix';

/** Compaction (0.86.0): a stored digest covering the first
 *  `coversUntil` history messages. The full history stays in the
 *  record beneath it — the marker is an overlay the materialization
 *  applies when assembling a call, never a deletion. */
export interface CompactionMarker {
  digest: string;
  coversUntil: number;
  createdAt: number;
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

export function loadPromptSnapshot(dataDir: string, sessionId: string): PromptSnapshot | null {
  try {
    return JSON.parse(fs.readFileSync(promptFileFor(dataDir, sessionId), 'utf8')) as PromptSnapshot;
  } catch {
    return null;
  }
}

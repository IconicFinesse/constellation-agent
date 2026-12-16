// Durable sessions in L2. A session is its history file; writes are atomic
// (tmp + rename in the same directory). History is saved BEFORE the model
// call as well as after the reply — a turn interrupted anywhere resumes
// from a truthful record, never from a UI's memory of it.
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { ChatMessage } from './prefix';

export interface Session {
  id: string;
  createdTs: number;
  history: ChatMessage[];
}

function sessionsDir(l2Dir: string): string {
  const dir = path.join(l2Dir, 'sessions');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function fileFor(l2Dir: string, id: string): string {
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error('invalid session id');
  return path.join(sessionsDir(l2Dir), `${id}.json`);
}

export function newSessionId(): string {
  return `s-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
}

export function loadSession(l2Dir: string, id: string): Session {
  try {
    return JSON.parse(fs.readFileSync(fileFor(l2Dir, id), 'utf8')) as Session;
  } catch {
    return { id, createdTs: Date.now(), history: [] };
  }
}

export function saveSession(l2Dir: string, session: Session): void {
  const file = fileFor(l2Dir, session.id);
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(session));
  fs.renameSync(tmp, file);
}

export function listSessions(l2Dir: string): string[] {
  return fs.readdirSync(sessionsDir(l2Dir))
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.slice(0, -5));
}

// Single-admin auth. The password is set by Brauk (first-run setup), stored
// as a scrypt hash in L1 — never in plaintext, never logged. Sessions are
// HMAC-signed tokens keyed by a secret that lives only in L1, so they verify
// statelessly and survive restarts without a session store.
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

interface AuthFile {
  passwordHash: string; // "scrypt:<saltHex>:<hashHex>"
  tokenSecret: string; // hex, generated at setup
}

const TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days — a product default, stated here

// Auth state is SERVICE-MANAGED state, so it lives in L1's service corner:
// <l1>/.service/ — a subdirectory the admin provisions as ca-owned (see
// habitat/provision.sh). The rest of L1 stays admin-owned and read-only to
// the service: the zone model holds, and the service gets exactly the one
// corner it legitimately needs to write. Agent code never sees L1 at all.
function authPath(l1Dir: string): string {
  return path.join(l1Dir, '.service', 'auth.json');
}

export function isConfigured(l1Dir: string): boolean {
  return fs.existsSync(authPath(l1Dir));
}

function readAuth(l1Dir: string): AuthFile | null {
  try {
    return JSON.parse(fs.readFileSync(authPath(l1Dir), 'utf8')) as AuthFile;
  } catch {
    return null;
  }
}

function hashPassword(password: string, saltHex?: string): string {
  const salt = saltHex ?? crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, Buffer.from(salt, 'hex'), 64).toString('hex');
  return `scrypt:${salt}:${hash}`;
}

/** First-run setup: set the admin password. Refuses if already configured. */
export function setupPassword(l1Dir: string, password: string): boolean {
  if (isConfigured(l1Dir)) return false;
  if (typeof password !== 'string' || password.length < 8) return false;
  const auth: AuthFile = {
    passwordHash: hashPassword(password),
    tokenSecret: crypto.randomBytes(32).toString('hex'),
  };
  fs.mkdirSync(path.dirname(authPath(l1Dir)), { recursive: true });
  fs.writeFileSync(authPath(l1Dir), JSON.stringify(auth), { mode: 0o600 });
  return true;
}

export function verifyPassword(l1Dir: string, password: string): boolean {
  const auth = readAuth(l1Dir);
  if (!auth || typeof password !== 'string') return false;
  const [, salt, expected] = auth.passwordHash.split(':');
  const actual = crypto.scryptSync(password, Buffer.from(salt, 'hex'), 64).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(expected, 'hex'));
}

/** Issue a signed session token: base64url(payload).base64url(hmac). */
export function issueToken(l1Dir: string): string | null {
  const auth = readAuth(l1Dir);
  if (!auth) return null;
  const payload = Buffer.from(JSON.stringify({ sub: 'admin', exp: Date.now() + TOKEN_TTL_MS })).toString('base64url');
  const sig = crypto.createHmac('sha256', Buffer.from(auth.tokenSecret, 'hex')).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyToken(l1Dir: string, token: string): boolean {
  const auth = readAuth(l1Dir);
  if (!auth || typeof token !== 'string') return false;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return false;
  const expected = crypto.createHmac('sha256', Buffer.from(auth.tokenSecret, 'hex')).update(payload).digest('base64url');
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { sub?: string; exp?: number };
    return data.sub === 'admin' && typeof data.exp === 'number' && data.exp > Date.now();
  } catch {
    return false;
  }
}

/** Change the admin password (Fidelity Step 8): the current password
 *  must verify; the new one replaces the hash AND rotates the token
 *  secret, so every existing session token dies — v1's standing note
 *  ("changing your password will sign you out everywhere") is the
 *  behavior, not just the copy. */
export function changePassword(l1Dir: string, current: string, next: string): { ok: true } | { ok: false; error: string } {
  const auth = readAuth(l1Dir);
  if (!auth) return { ok: false, error: 'auth is not configured' };
  if (typeof next !== 'string' || next.length < 8) return { ok: false, error: 'the new password needs at least 8 characters' };
  if (!verifyPassword(l1Dir, current)) return { ok: false, error: 'the current password does not match' };
  const updated: AuthFile = {
    passwordHash: hashPassword(next),
    tokenSecret: crypto.randomBytes(32).toString('hex'),
  };
  fs.writeFileSync(authPath(l1Dir), JSON.stringify(updated), { mode: 0o600 });
  return { ok: true };
}

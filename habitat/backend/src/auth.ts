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
function authPath(dataDir: string): string {
  return path.join(dataDir, '.service', 'auth.json');
}

export function isConfigured(dataDir: string): boolean {
  return fs.existsSync(authPath(dataDir));
}

function readAuth(dataDir: string): AuthFile | null {
  try {
    return JSON.parse(fs.readFileSync(authPath(dataDir), 'utf8')) as AuthFile;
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
export function setupPassword(dataDir: string, password: string): boolean {
  if (isConfigured(dataDir)) return false;
  if (typeof password !== 'string' || password.length < 8) return false;
  const auth: AuthFile = {
    passwordHash: hashPassword(password),
    tokenSecret: crypto.randomBytes(32).toString('hex'),
  };
  fs.mkdirSync(path.dirname(authPath(dataDir)), { recursive: true });
  fs.writeFileSync(authPath(dataDir), JSON.stringify(auth), { mode: 0o600 });
  return true;
}

export function verifyPassword(dataDir: string, password: string): boolean {
  const auth = readAuth(dataDir);
  if (!auth || typeof password !== 'string') return false;
  const [, salt, expected] = auth.passwordHash.split(':');
  const actual = crypto.scryptSync(password, Buffer.from(salt, 'hex'), 64).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(expected, 'hex'));
}

/** Issue a signed session token: base64url(payload).base64url(hmac).
 *  The TTL parameter exists for the screenshot tool (0.84.0), which
 *  mints a five-minute token for a disposable capture container;
 *  ordinary sign-ins keep the 30-day default. */
export function issueToken(dataDir: string, ttlMs: number = TOKEN_TTL_MS): string | null {
  const auth = readAuth(dataDir);
  if (!auth) return null;
  const payload = Buffer.from(JSON.stringify({ sub: 'admin', exp: Date.now() + ttlMs })).toString('base64url');
  const sig = crypto.createHmac('sha256', Buffer.from(auth.tokenSecret, 'hex')).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyToken(dataDir: string, token: string): boolean {
  const auth = readAuth(dataDir);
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
export function changePassword(dataDir: string, current: string, next: string): { ok: true } | { ok: false; error: string } {
  const auth = readAuth(dataDir);
  if (!auth) return { ok: false, error: 'auth is not configured' };
  if (typeof next !== 'string' || next.length < 8) return { ok: false, error: 'the new password needs at least 8 characters' };
  if (!verifyPassword(dataDir, current)) return { ok: false, error: 'the current password does not match' };
  const updated: AuthFile = {
    passwordHash: hashPassword(next),
    tokenSecret: crypto.randomBytes(32).toString('hex'),
  };
  fs.writeFileSync(authPath(dataDir), JSON.stringify(updated), { mode: 0o600 });
  return { ok: true };
}

import fs from 'node:fs';
import path from 'node:path';

// Read-only file surface over the writable layer (Phase 3 Step 5).
// The file explorer module browses L2; writes stay with the agent's
// gated tools, by design. Confinement is the whole contract: paths
// resolve inside L2 or not at all — `..`, absolute paths, and symlink
// escapes all read as "not found".

export interface FileEntry { name: string; dir: boolean; size: number }
export interface FileListing { path: string; entries: FileEntry[] }
export interface FileContent { path: string; content: string; size: number; truncated: boolean }

const MAX_READ = 200_000;

function confined(l2Dir: string, rel: string): string | null {
  if (typeof rel !== 'string') return null;
  const clean = rel.replace(/\\/g, '/').replace(/^\/+/, '');
  if (clean.split('/').some((seg) => seg === '..')) return null;
  const root = fs.realpathSync(l2Dir);
  const target = path.join(root, clean);
  if (target !== root && !target.startsWith(root + path.sep)) return null;
  if (fs.existsSync(target)) {
    const real = fs.realpathSync(target);
    if (real !== root && !real.startsWith(root + path.sep)) return null;
    return real;
  }
  return target; // nonexistent-but-confined: the caller reports not found
}

export function listFiles(l2Dir: string, rel: string): FileListing | null {
  const target = confined(l2Dir, rel || '');
  if (target === null || !fs.existsSync(target) || !fs.statSync(target).isDirectory()) return null;
  const entries = fs.readdirSync(target, { withFileTypes: true })
    .map((e) => {
      const full = path.join(target, e.name);
      let size = 0;
      try { size = fs.statSync(full).size; } catch { /* dangling link */ }
      return { name: e.name, dir: e.isDirectory(), size };
    })
    .sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1));
  return { path: rel || '', entries };
}

const BINARY_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.pdf', '.zip', '.gz', '.tgz', '.woff', '.woff2', '.mp3', '.mp4', '.wasm', '.node']);

export function readFileText(l2Dir: string, rel: string): FileContent | { path: string; binary: true } | null {
  const target = confined(l2Dir, rel);
  if (target === null || !fs.existsSync(target) || !fs.statSync(target).isFile()) return null;
  if (BINARY_EXT.has(path.extname(target).toLowerCase())) return { path: rel, binary: true };
  const buf = fs.readFileSync(target);
  if (buf.includes(0)) return { path: rel, binary: true };
  const truncated = buf.length > MAX_READ;
  return { path: rel, content: buf.subarray(0, MAX_READ).toString('utf8'), size: buf.length, truncated };
}

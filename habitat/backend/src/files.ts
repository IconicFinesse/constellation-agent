import fs from 'node:fs';
import path from 'node:path';

// File surface over the writable layer (Phase 3 Step 5 reads;
// Fidelity Step 7 writes, per D-F-1). The file explorer module is a
// full manager over this surface: reads, writes, renames, copies,
// deletes, editor reads, and ZIP downloads — Brauk's hands in the UI
// under admin auth. The agent's writes still ride its gated tools.
// Confinement is the whole contract: paths resolve inside L2 or not
// at all — `..`, absolute paths, and symlink escapes all fail.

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

/**
 * A bounded sketch of the writable layer's top levels (Fidelity 5B,
 * situated context): names only, directories first, children capped
 * per directory, machinery directories skipped. This is the map the
 * agent gets every turn — contents still take a deliberate file_read.
 */
export function homeSketch(l2Dir: string): { text: string; entries: number } | null {
  const SKIP = new Set(['.module-cache', '.git']);
  const MAX_TOP = 32;
  const MAX_CHILDREN = 8;
  let top: fs.Dirent[];
  try {
    top = fs.readdirSync(l2Dir, { withFileTypes: true });
  } catch {
    return null;
  }
  const visible = top
    .filter((e) => !SKIP.has(e.name))
    .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
    .slice(0, MAX_TOP);
  if (!visible.length) return null;
  const lines: string[] = ['Your home — the writable layer, top levels:'];
  let entries = 0;
  for (const e of visible) {
    entries += 1;
    if (!e.isDirectory()) {
      lines.push(`- ${e.name}`);
      continue;
    }
    let children: string[] = [];
    let more = 0;
    try {
      const kids = fs.readdirSync(path.join(l2Dir, e.name), { withFileTypes: true })
        .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
      entries += kids.length;
      more = Math.max(0, kids.length - MAX_CHILDREN);
      children = kids.slice(0, MAX_CHILDREN).map((k) => (k.isDirectory() ? `${k.name}/` : k.name));
    } catch { /* an unreadable corner lists as an empty dir */ }
    lines.push(`- ${e.name}/: ${children.join(', ')}${more ? `, +${more} more` : ''}`);
  }
  return { text: lines.join('\n'), entries };
}

// ---------------------------------------------------------------------
// Write surface (Fidelity Step 7, D-F-1): the file manager's mutations
// under the same confinement contract as the reads. Every operation
// resolves through the confined parent directory (realpath-checked),
// so symlink escapes and `..` read as failures, never as writes.
// ---------------------------------------------------------------------

export type WriteResult = { ok: true } | { ok: false; error: string };
const fail = (error: string): WriteResult => ({ ok: false, error });

export const EDIT_MAX = 1_000_000;

function confinedParent(l2Dir: string, rel: string): { dir: string; name: string } | null {
  if (typeof rel !== 'string') return null;
  const clean = rel.replace(/\\/g, '/').replace(/^\/+/, '');
  const segs = clean.split('/').filter(Boolean);
  if (!segs.length || segs.some((s) => s === '..' || s === '.')) return null;
  const name = segs[segs.length - 1];
  const parentRel = segs.slice(0, -1).join('/');
  const root = fs.realpathSync(l2Dir);
  const parent = parentRel ? confined(l2Dir, parentRel) : root;
  if (parent === null || !fs.existsSync(parent) || !fs.statSync(parent).isDirectory()) return null;
  return { dir: parent, name };
}

export function writeFileText(l2Dir: string, rel: string, content: string): WriteResult {
  const p = confinedParent(l2Dir, rel);
  if (!p) return fail('path is outside the writable layer or its folder does not exist');
  const target = path.join(p.dir, p.name);
  if (fs.existsSync(target) && fs.statSync(target).isDirectory()) return fail('a folder with that name exists');
  if (fs.existsSync(target)) {
    // Overwriting through a symlink that escapes is a write outside.
    const real = fs.realpathSync(target);
    const root = fs.realpathSync(l2Dir);
    if (real !== root && !real.startsWith(root + path.sep)) return fail('the file resolves outside the writable layer');
  }
  fs.writeFileSync(target, content, 'utf8');
  return { ok: true };
}

export function createFolder(l2Dir: string, rel: string): WriteResult {
  const p = confinedParent(l2Dir, rel);
  if (!p) return fail('path is outside the writable layer or its folder does not exist');
  const target = path.join(p.dir, p.name);
  if (fs.existsSync(target)) return fail('something with that name already exists');
  fs.mkdirSync(target);
  return { ok: true };
}

export function renamePath(l2Dir: string, from: string, to: string): WriteResult {
  const src = confined(l2Dir, from);
  if (src === null || !fs.existsSync(src)) return fail('source not found');
  const p = confinedParent(l2Dir, to);
  if (!p) return fail('destination is outside the writable layer or its folder does not exist');
  const dest = path.join(p.dir, p.name);
  if (fs.existsSync(dest)) return fail('something with that name already exists at the destination');
  if (dest === src || dest.startsWith(src + path.sep)) return fail('a folder cannot move into itself');
  fs.renameSync(src, dest);
  return { ok: true };
}

export function copyPaths(l2Dir: string, froms: string[], toDirRel: string): WriteResult {
  const destDir = confined(l2Dir, toDirRel || '');
  if (destDir === null || !fs.existsSync(destDir) || !fs.statSync(destDir).isDirectory()) return fail('destination folder not found');
  for (const from of froms) {
    const src = confined(l2Dir, from);
    if (src === null || !fs.existsSync(src)) return fail(`source not found: ${from}`);
    const dest = path.join(destDir, path.basename(src));
    if (fs.existsSync(dest)) return fail(`something named ${path.basename(src)} already exists at the destination`);
    if (dest === src || dest.startsWith(src + path.sep)) return fail('a folder cannot copy into itself');
    fs.cpSync(src, dest, { recursive: true });
  }
  return { ok: true };
}

export function deletePaths(l2Dir: string, rels: string[]): WriteResult {
  const root = fs.realpathSync(l2Dir);
  for (const rel of rels) {
    const target = confined(l2Dir, rel);
    if (target === null || target === root || !fs.existsSync(target)) return fail(`not found: ${rel}`);
    fs.rmSync(target, { recursive: true, force: true });
  }
  return { ok: true };
}

export interface EditContent { path: string; content: string; size: number; tooBig: boolean }
export function readFileForEdit(l2Dir: string, rel: string): EditContent | { path: string; binary: true } | null {
  const target = confined(l2Dir, rel);
  if (target === null || !fs.existsSync(target) || !fs.statSync(target).isFile()) return null;
  if (BINARY_EXT.has(path.extname(target).toLowerCase())) return { path: rel, binary: true };
  const size = fs.statSync(target).size;
  if (size > EDIT_MAX) return { path: rel, content: '', size, tooBig: true };
  const buf = fs.readFileSync(target);
  if (buf.includes(0)) return { path: rel, binary: true };
  return { path: rel, content: buf.toString('utf8'), size, tooBig: false };
}

/** Entries for a ZIP download: a file zips as itself; a folder zips
 *  with its name as the top entry, contents beneath it. */
export function collectZipEntries(l2Dir: string, rel: string): { name: string; data: Buffer }[] | null {
  const target = confined(l2Dir, rel);
  if (target === null || !fs.existsSync(target)) return null;
  const entries: { name: string; data: Buffer }[] = [];
  const topName = path.basename(target);
  const walk = (abs: string, zipPath: string): void => {
    const st = fs.statSync(abs);
    if (st.isDirectory()) {
      for (const child of fs.readdirSync(abs)) walk(path.join(abs, child), `${zipPath}/${child}`);
    } else if (st.isFile()) {
      if (entries.length >= 2000) throw new Error('too many entries to zip');
      entries.push({ name: zipPath, data: fs.readFileSync(abs) });
    }
  };
  walk(target, topName);
  return entries;
}

/** Resolve a download target inside the layer (files and folders). */
export function resolveDownload(l2Dir: string, rel: string): { abs: string; isDir: boolean; name: string } | null {
  const target = confined(l2Dir, rel);
  if (target === null || !fs.existsSync(target)) return null;
  const st = fs.statSync(target);
  return { abs: target, isDir: st.isDirectory(), name: path.basename(target) };
}

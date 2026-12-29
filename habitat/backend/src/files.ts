import fs from 'node:fs';
import path from 'node:path';

// File surface over three layers: L0 is read-only image recovery,
// L1 is the editable product checkout at <dataDir>/system, and L2 is
// private lived-in state at <dataDir>. Bare relative paths remain L2.
// Product writes are committed through system-layer.ts after validation;
// this lower-level door refuses direct L1 mutations so nothing bypasses it.

export interface FileEntry { name: string; dir: boolean; size: number }
export interface FileListing { path: string; entries: FileEntry[] }
export interface FileContent { path: string; content: string; size: number; truncated: boolean }

const MAX_READ = 200_000;

// The system layer's root inside the container (the habitat install
// tree). server.ts sets it at startup; tests point it at a fixture.
let l0Root = '/opt/ca/factory';
export function setL0Root(dir: string): void { l0Root = dir; }
export function getL0Root(): string { return l0Root; }

export const SYSTEM_SUBDIR = 'system';
export function systemRootFor(dataDir: string): string { return path.join(dataDir, SYSTEM_SUBDIR); }

interface Layered { root: string; inner: string; layer: 'L0' | 'L1' | 'L2'; readonly: boolean }
const PRIVATE_RESERVED = new Set([SYSTEM_SUBDIR, '.system-state', '.module-cache', '.git', '.service']);
export function isPrivateReserved(inner: string): boolean {
  const first = inner.replace(/^\/+/, '').split('/')[0];
  return PRIVATE_RESERVED.has(first);
}
function layered(dataDir: string, rel: string): Layered | null {
  if (typeof rel !== 'string') return null;
  const clean = rel.replace(/\\/g, '/').replace(/^\/+/, '');
  if (clean === 'L0' || clean.startsWith('L0/')) {
    let inner = clean.slice(3);
    // The factory stores the shipped root rail at root/AGENTS.md; L0/AGENTS.md
    // stays the stable runtime-rail address. Test fixtures may hold it directly.
    if ((inner === 'AGENTS.md') && !fs.existsSync(path.join(l0Root, inner)) && fs.existsSync(path.join(l0Root, 'root', 'AGENTS.md'))) inner = 'root/AGENTS.md';
    return { root: l0Root, inner, layer: 'L0', readonly: true };
  }
  if (clean === 'L1' || clean.startsWith('L1/')) {
    const inner = clean === 'L1' ? '' : clean.slice(3);
    // L1 reads only product-owned tree roots; private paths never traverse here.
    if (inner && !['modules', 'authoring', 'starter', 'root'].some((p) => inner === p || inner.startsWith(p + '/'))) return null;
    if (inner.startsWith('modules/') && !inner.startsWith('modules/_core')) {
      const rest = inner.slice('modules/'.length);
      if (rest === '' || rest !== '_core' && !rest.startsWith('_core/')) return null;
    }
    return { root: systemRootFor(dataDir), inner, layer: 'L1', readonly: false };
  }
  const inner = clean === 'L2' ? '' : clean.startsWith('L2/') ? clean.slice(3) : clean;
  if (inner === 'modules/_core' || inner.startsWith('modules/_core/')) {
    return { root: systemRootFor(dataDir), inner, layer: 'L1', readonly: false };
  }
  if (isPrivateReserved(inner)) return null;
  return { root: dataDir, inner, layer: 'L2', readonly: false };
}

export const L0_READONLY_ERROR = 'L0 is read-only — the image factory seed cannot be changed from here';
export const L1_VALIDATED_ERROR = 'L1 product files are edited through validated system changesets, not direct file writes';

function confined(dataDir: string, rel: string): string | null {
  if (typeof rel !== 'string') return null;
  const clean = rel.replace(/\\/g, '/').replace(/^\/+/, '');
  if (clean.split('/').some((seg) => seg === '..')) return null;
  let root: string;
  try { root = fs.realpathSync(dataDir); } catch { return null; }
  const target = path.join(root, clean);
  if (target !== root && !target.startsWith(root + path.sep)) return null;
  if (fs.existsSync(target)) {
    const real = fs.realpathSync(target);
    if (real !== root && !real.startsWith(root + path.sep)) return null;
    return real;
  }
  return target; // nonexistent-but-confined: the caller reports not found
}

/** Raw confined listing under an arbitrary root (no layer routing) —
 *  the module storage door lists its own root through this. */
export function listDirConfined(rootDir: string, rel: string): FileListing | null {
  const target = confined(rootDir, rel || '');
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

export function listFiles(dataDir: string, rel: string): FileListing | null {
  const clean = (rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (clean === '') {
    return { path: '', entries: [
      { name: 'L0', dir: true, size: 0 },
      { name: 'L1', dir: true, size: 0 },
      { name: 'L2', dir: true, size: 0 },
    ] };
  }
  const lay = layered(dataDir, rel);
  if (!lay) return null;
  let listing = listDirConfined(lay.root, lay.inner);
  if (listing && lay.layer === 'L0' && lay.inner === '' && !fs.existsSync(path.join(lay.root, 'AGENTS.md')) && fs.existsSync(path.join(lay.root, 'root', 'AGENTS.md'))) {
    listing = { ...listing, entries: [...listing.entries, { name: 'AGENTS.md', dir: false, size: 0 }].sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1)) };
  }
  if (listing && lay.layer !== 'L2' && lay.inner === '') listing = { ...listing, entries: listing.entries.filter((e) => !e.name.startsWith('.')) };
  if (listing && lay.layer === 'L2') listing = { ...listing, entries: listing.entries.filter((e) => !isPrivateReserved(e.name)) };
  if (listing && lay.layer === 'L1' && lay.inner === 'modules') listing = { ...listing, entries: listing.entries.filter((e) => e.name === '_core') };
  return listing ? { ...listing, path: rel } : null;
}

const BINARY_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.pdf', '.zip', '.gz', '.tgz', '.woff', '.woff2', '.mp3', '.mp4', '.wasm', '.node']);

/** Confined binary read through the layered door (0.83.0, for
 *  vision): the file's bytes, or null when the path escapes, is
 *  missing, is not a file, or exceeds maxBytes. The caller decides
 *  what the bytes mean (mime by extension, in vision.ts). */
export function readBinaryLayered(dataDir: string, rel: string, maxBytes: number): Buffer | null {
  const lay = layered(dataDir, rel);
  if (!lay) return null;
  const target = confined(lay.root, lay.inner);
  if (target === null || !fs.existsSync(target) || !fs.statSync(target).isFile()) return null;
  if (fs.statSync(target).size > maxBytes) return null;
  return fs.readFileSync(target);
}

/** Raw confined text read under an arbitrary root (no layer routing). */
export function readTextConfined(rootDir: string, rel: string): FileContent | { path: string; binary: true } | null {
  const target = confined(rootDir, rel);
  if (target === null || !fs.existsSync(target) || !fs.statSync(target).isFile()) return null;
  if (BINARY_EXT.has(path.extname(target).toLowerCase())) return { path: rel, binary: true };
  const buf = fs.readFileSync(target);
  if (buf.includes(0)) return { path: rel, binary: true };
  const truncated = buf.length > MAX_READ;
  return { path: rel, content: buf.subarray(0, MAX_READ).toString('utf8'), size: buf.length, truncated };
}

/** Raw confined write under an arbitrary root (the module KV store's
 *  write path, 0.78.0): the same confinement as the reads, atomic via
 *  a sibling temp file + rename. False when the path escapes. */
export function writeTextConfined(rootDir: string, rel: string, content: string): boolean {
  const target = confined(rootDir, rel);
  if (target === null) return false;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, target);
  return true;
}

/** Raw confined delete under an arbitrary root (0.78.0). False when
 *  the path escapes; a missing file is a successful no-op. */
export function deleteConfined(rootDir: string, rel: string): boolean {
  const target = confined(rootDir, rel);
  if (target === null) return false;
  try { fs.unlinkSync(target); } catch { /* already gone */ }
  return true;
}

export function readFileText(dataDir: string, rel: string): FileContent | { path: string; binary: true } | null {
  const lay = layered(dataDir, rel);
  if (!lay) return null;
  const out = readTextConfined(lay.root, lay.inner);
  return out ? { ...out, path: rel } : null;
}

/** Line-sliced text read (0.89.0): backs file_read's offset/limit so a
 *  spill file bigger than MAX_READ stays readable in slices. offset is a
 *  1-based line number; limit a line count (null = to the end). Same
 *  confinement and binary rules as readTextConfined; the returned slice
 *  is itself capped at MAX_READ chars with `truncated` set. */
export interface FileLineContent extends FileContent { startLine: number; endLine: number; totalLines: number }
export function readTextLinesConfined(rootDir: string, rel: string, offset: number, limit: number | null): FileLineContent | { path: string; binary: true } | null {
  const target = confined(rootDir, rel);
  if (target === null || !fs.existsSync(target) || !fs.statSync(target).isFile()) return null;
  if (BINARY_EXT.has(path.extname(target).toLowerCase())) return { path: rel, binary: true };
  const buf = fs.readFileSync(target);
  if (buf.includes(0)) return { path: rel, binary: true };
  const all = buf.toString('utf8').split('\n');
  const totalLines = all.length;
  const start = Math.min(Math.max(1, Math.floor(offset)), totalLines);
  const count = limit === null ? totalLines - start + 1 : Math.max(0, Math.floor(limit));
  const slice = all.slice(start - 1, start - 1 + count);
  let content = slice.join('\n');
  const truncated = content.length > MAX_READ;
  if (truncated) content = content.slice(0, MAX_READ);
  return { path: rel, content, size: buf.length, truncated, startLine: start, endLine: start + Math.max(0, slice.length) - 1, totalLines };
}

export function readFileTextLines(dataDir: string, rel: string, offset: number, limit: number | null): FileLineContent | { path: string; binary: true } | null {
  const lay = layered(dataDir, rel);
  if (!lay) return null;
  const out = readTextLinesConfined(lay.root, lay.inner, offset, limit);
  return out ? { ...out, path: rel } : null;
}

/**
 * A bounded sketch of the private layer's top levels (Fidelity 5B,
 * situated context): names only, directories first, children capped
 * per directory, machinery directories skipped. This is the map the
 * agent gets every turn — contents still take a deliberate file_read.
 */
export function homeSketch(dataDir: string): { text: string; entries: number } | null {
  const SKIP = new Set(['.module-cache', '.git', '.system-state', SYSTEM_SUBDIR]);
  const MAX_TOP = 32;
  const MAX_CHILDREN = 8;
  let top: fs.Dirent[];
  try {
    top = fs.readdirSync(dataDir, { withFileTypes: true });
  } catch {
    return null;
  }
  const visible = top
    .filter((e) => !SKIP.has(e.name))
    .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
    .slice(0, MAX_TOP);
  if (!visible.length) return null;
  const lines: string[] = ['Your home — the private layer, top levels:'];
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
      const kids = fs.readdirSync(path.join(dataDir, e.name), { withFileTypes: true })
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

function confinedParent(dataDir: string, rel: string): { dir: string; name: string } | null {
  if (typeof rel !== 'string') return null;
  const clean = rel.replace(/\\/g, '/').replace(/^\/+/, '');
  const segs = clean.split('/').filter(Boolean);
  if (!segs.length || segs.some((s) => s === '..' || s === '.')) return null;
  const name = segs[segs.length - 1];
  const parentRel = segs.slice(0, -1).join('/');
  const root = fs.realpathSync(dataDir);
  const parent = parentRel ? confined(dataDir, parentRel) : root;
  if (parent === null || !fs.existsSync(parent) || !fs.statSync(parent).isDirectory()) return null;
  return { dir: parent, name };
}

export function writeFileText(dataDir: string, rel: string, content: string): WriteResult {
  const lay = layered(dataDir, rel);
  if (!lay) return fail('path is outside the private layer or its folder does not exist');
  if (lay.readonly) return fail(L0_READONLY_ERROR);
  if (lay.layer === 'L1') return fail(L1_VALIDATED_ERROR);
  const p = confinedParent(lay.root, lay.inner);
  if (!p) return fail('path is outside the private layer or its folder does not exist');
  const target = path.join(p.dir, p.name);
  if (fs.existsSync(target) && fs.statSync(target).isDirectory()) return fail('a folder with that name exists');
  if (fs.existsSync(target)) {
    // Overwriting through a symlink that escapes is a write outside.
    const real = fs.realpathSync(target);
    const root = fs.realpathSync(lay.root);
    if (real !== root && !real.startsWith(root + path.sep)) return fail('the file resolves outside the private layer');
  }
  fs.writeFileSync(target, content, 'utf8');
  return { ok: true };
}

export function createFolder(dataDir: string, rel: string): WriteResult {
  const lay = layered(dataDir, rel);
  if (!lay) return fail('path is outside the private layer or its folder does not exist');
  if (lay.readonly) return fail(L0_READONLY_ERROR);
  if (lay.layer === 'L1') return fail(L1_VALIDATED_ERROR);
  const p = confinedParent(lay.root, lay.inner);
  if (!p) return fail('path is outside the private layer or its folder does not exist');
  const target = path.join(p.dir, p.name);
  if (fs.existsSync(target)) return fail('something with that name already exists');
  fs.mkdirSync(target);
  return { ok: true };
}

export function renamePath(dataDir: string, from: string, to: string): WriteResult {
  const fromLay = layered(dataDir, from);
  const toLay = layered(dataDir, to);
  if (!fromLay || !toLay) return fail('path is outside the private layer');
  if (fromLay.readonly || toLay.readonly) return fail(L0_READONLY_ERROR);
  if (fromLay.layer === 'L1' || toLay.layer === 'L1') return fail(L1_VALIDATED_ERROR);
  if (fromLay.layer !== toLay.layer) return fail('cannot move between layers — copy instead');
  const src = confined(fromLay.root, fromLay.inner);
  if (src === null || !fs.existsSync(src)) return fail('source not found');
  const p = confinedParent(toLay.root, toLay.inner);
  if (!p) return fail('destination is outside the private layer or its folder does not exist');
  const dest = path.join(p.dir, p.name);
  if (fs.existsSync(dest)) return fail('something with that name already exists at the destination');
  if (dest === src || dest.startsWith(src + path.sep)) return fail('a folder cannot move into itself');
  fs.renameSync(src, dest);
  return { ok: true };
}

export function copyPaths(dataDir: string, froms: string[], toDirRel: string): WriteResult {
  const destLay = layered(dataDir, toDirRel || '');
  if (!destLay) return fail('destination folder not found');
  if (destLay.readonly) return fail(L0_READONLY_ERROR);
  if (destLay.layer === 'L1') return fail(L1_VALIDATED_ERROR);
  const destDir = confined(destLay.root, destLay.inner || '');
  if (destDir === null || !fs.existsSync(destDir) || !fs.statSync(destDir).isDirectory()) return fail('destination folder not found');
  for (const from of froms) {
    // Copying OUT of L0 into L1 is the one cross-layer flow allowed:
    // it is a read of the system layer plus a write to the user's.
    const fromLay = layered(dataDir, from);
    if (!fromLay) return fail(`source not found: ${from}`);
    const src = confined(fromLay.root, fromLay.inner);
    if (src === null || !fs.existsSync(src)) return fail(`source not found: ${from}`);
    const dest = path.join(destDir, path.basename(src));
    if (fs.existsSync(dest)) return fail(`something named ${path.basename(src)} already exists at the destination`);
    if (dest === src || dest.startsWith(src + path.sep)) return fail('a folder cannot copy into itself');
    fs.cpSync(src, dest, { recursive: true });
  }
  return { ok: true };
}

export function deletePaths(dataDir: string, rels: string[]): WriteResult {
  for (const rel of rels) {
    const lay = layered(dataDir, rel);
    if (!lay) return fail(`not found: ${rel}`);
    if (lay.readonly) return fail(L0_READONLY_ERROR);
    if (lay.layer === 'L1') return fail(L1_VALIDATED_ERROR);
    const root = fs.realpathSync(lay.root);
    const target = confined(lay.root, lay.inner);
    if (target === null || target === root || !fs.existsSync(target)) return fail(`not found: ${rel}`);
    fs.rmSync(target, { recursive: true, force: true });
  }
  return { ok: true };
}

export interface EditContent { path: string; content: string; size: number; tooBig: boolean }
export function readFileForEdit(dataDir: string, rel: string): EditContent | { path: string; binary: true } | null {
  const lay = layered(dataDir, rel);
  if (!lay) return null;
  const target = confined(lay.root, lay.inner);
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
export function collectZipEntries(dataDir: string, rel: string): { name: string; data: Buffer }[] | null {
  const lay = layered(dataDir, rel);
  if (!lay) return null;
  const target = confined(lay.root, lay.inner);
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
export function resolveDownload(dataDir: string, rel: string): { abs: string; isDir: boolean; name: string } | null {
  const lay = layered(dataDir, rel);
  if (!lay) return null;
  const target = confined(lay.root, lay.inner);
  if (target === null || !fs.existsSync(target)) return null;
  const st = fs.statSync(target);
  return { abs: target, isDir: st.isDirectory(), name: path.basename(target) };
}

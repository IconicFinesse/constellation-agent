// Memory core (Phase 4): the agent's memory as open files in the
// writable private layer — L1 `memory/*.include.md`, v1's format exactly.
// A heading is a section; a bullet or plain line is an entry; entries
// are addressed by their raw line number, and every write is built
// from the file's original lines so untouched content survives
// byte-for-byte (round-trip fidelity is the contract — the Memory
// Atlas parser is the reference implementation of the format).
//
// Reads are projections. Writes are entry-level: add a line, replace
// an entry's text (its bullet marker is preserved), remove a line.
// All writes version through the layer's git history (noteChange).

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { noteChange } from './versioning';

export const MEMORY_FILE_RE = /^[a-z0-9][a-z0-9-_.]*\.include\.md$/;
export const OVERSIZED_TOKENS = 150;

export function estimateTokens(text: string): number {
  return Math.max(0, Math.round(String(text || '').length / 4));
}

export interface MemoryEntry {
  /** Raw 0-based line number in the file — the entry's address. */
  line: number;
  section: string;
  text: string;
  ordinal: number;
  tokens: number;
  oversized: boolean;
}

export interface MemoryFile {
  name: string;
  bytes: number;
  entries: MemoryEntry[];
  tokens: number;
}

/** Parse a memory file's entries (v1/Atlas semantics, line-accurate). */
export function parseMemoryEntries(content: string): MemoryEntry[] {
  const entries: MemoryEntry[] = [];
  let section = '';
  let ordinal = 0;
  String(content || '').split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (!line) return;
    const heading = line.match(/^#{1,3}\s+(.+)$/);
    if (heading) { section = heading[1].trim(); return; }
    if (line.startsWith('```')) return;
    const bullet = line.match(/^[-*]\s+(.+)$/);
    const text = bullet ? bullet[1].trim() : line;
    if (text) {
      entries.push({
        line: index, section, text, ordinal: ordinal++,
        tokens: estimateTokens(text), oversized: estimateTokens(text) > OVERSIZED_TOKENS,
      });
    }
  });
  return entries;
}

export function assertMemoryFileName(name: string): string {
  const clean = String(name || '');
  if (!MEMORY_FILE_RE.test(clean) || clean.includes('/') || clean.includes('\\')) {
    throw new Error(`invalid memory file name: ${name}`);
  }
  return clean;
}

export class MemoryStore {
  readonly dir: string;

  constructor(private readonly dataDir: string) {
    this.dir = path.join(dataDir, 'memory');
  }

  private filePath(name: string): string {
    return path.join(this.dir, assertMemoryFileName(name));
  }

  private readRaw(name: string): string | null {
    const file = this.filePath(name);
    if (!existsSync(file)) return null;
    return readFileSync(file, 'utf8');
  }

  private writeRaw(name: string, content: string, what: string): void {
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(this.filePath(name), content, 'utf8');
    noteChange(this.dataDir, path.join('memory', name), what);
  }

  list(): MemoryFile[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir)
      .filter((name) => MEMORY_FILE_RE.test(name))
      .sort()
      .map((name) => {
        const content = this.readRaw(name) ?? '';
        return {
          name,
          bytes: Buffer.byteLength(content, 'utf8'),
          entries: parseMemoryEntries(content),
          tokens: estimateTokens(content),
        };
      });
  }

  read(name: string): { name: string; content: string; entries: MemoryEntry[] } | null {
    let content: string | null;
    try { content = this.readRaw(name); } catch { return null; }
    if (content === null) return null;
    return { name, content, entries: parseMemoryEntries(content) };
  }

  /** Every memory file's content, filename order — the prompt view. */
  allContent(): { name: string; content: string }[] {
    return this.list().map((f) => ({ name: f.name, content: this.readRaw(f.name) ?? '' }));
  }

  /** Create a topic file (Fidelity Step 9, v1's Atlas creator):
   *  a topic slug becomes `<slug>.transient.include.md` with a single
   *  heading. Refuses when the file already exists. */
  createFile(topic: string): string {
    const slug = String(topic || '').trim().toLowerCase().replace(/[\s_]+/g, '-');
    if (!/^[a-z0-9][a-z0-9-_]*$/.test(slug)) throw new Error('a topic name is letters, numbers, dashes (e.g. garden, work, reading)');
    const name = `${slug}.transient.include.md`;
    assertMemoryFileName(name);
    if (this.readRaw(name) !== null) throw new Error(`topic file already exists: ${name}`);
    const title = slug.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    this.writeRaw(name, `# ${title}\n`, 'memory topic file created');
    return name;
  }

  addEntry(name: string, text: string, section?: string): MemoryEntry {
    const clean = String(text || '').trim();
    if (!clean) throw new Error('entry text is empty');
    if (/[\r\n]/.test(clean)) throw new Error('an entry is a single line');
    const content = this.readRaw(name);
    if (content === null) throw new Error(`no such memory file: ${name}`);
    const lines = content.split('\n');
    let insertAt = lines.length;
    if (section) {
      // Insert after the last entry line under the named heading
      // (or directly after the heading when the section is empty).
      let headingLine = -1;
      let lastEntry = -1;
      let current = '';
      lines.forEach((raw, i) => {
        const line = raw.trim();
        const heading = line.match(/^#{1,3}\s+(.+)$/);
        if (heading) { current = heading[1].trim(); if (current === section) headingLine = i; return; }
        if (current === section && line && !line.startsWith('```')) lastEntry = i;
      });
      if (headingLine < 0) throw new Error(`no such section: ${section}`);
      insertAt = (lastEntry >= 0 ? lastEntry : headingLine) + 1;
    } else if (lines.length === 1 && lines[0] === '') {
      insertAt = 0;
      lines.length = 0;
      lines.push(clean);
      this.writeRaw(name, lines.join('\n'), 'memory add');
      return parseMemoryEntries(lines.join('\n')).find((e) => e.text === clean) as MemoryEntry;
    }
    lines.splice(insertAt, 0, clean);
    const next = lines.join('\n');
    this.writeRaw(name, next, 'memory add');
    const entry = parseMemoryEntries(next).find((e) => e.line === insertAt);
    if (!entry) throw new Error('entry did not survive the write');
    return entry;
  }

  editEntry(name: string, line: number, text: string): MemoryEntry {
    const clean = String(text || '').trim();
    if (!clean) throw new Error('entry text is empty');
    if (/[\r\n]/.test(clean)) throw new Error('an entry is a single line');
    const content = this.readRaw(name);
    if (content === null) throw new Error(`no such memory file: ${name}`);
    const entries = parseMemoryEntries(content);
    const target = entries.find((e) => e.line === line);
    if (!target) throw new Error(`line ${line} is not a memory entry`);
    const lines = content.split('\n');
    const bullet = lines[line].match(/^(\s*[-*]\s+)/);
    lines[line] = (bullet ? bullet[1] : '') + clean;
    const next = lines.join('\n');
    this.writeRaw(name, next, 'memory edit');
    const entry = parseMemoryEntries(next).find((e) => e.line === line);
    if (!entry) throw new Error('entry did not survive the write');
    return entry;
  }

  deleteEntry(name: string, line: number): void {
    const content = this.readRaw(name);
    if (content === null) throw new Error(`no such memory file: ${name}`);
    const entries = parseMemoryEntries(content);
    if (!entries.some((e) => e.line === line)) throw new Error(`line ${line} is not a memory entry`);
    const lines = content.split('\n');
    lines.splice(line, 1);
    this.writeRaw(name, lines.join('\n'), 'memory delete');
  }
}

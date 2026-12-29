// Starforge core (Phase 4 Step 7): benches — one persistent, primed
// workspace per module project. A bench is a record (title, an
// optional 1:1 binding to a module, its own engine session) plus a
// brief (the project's durable memory) under L1 `starforge/`.
//
// 2.0 mapping of the v1 design: the bench's chat is an ordinary
// engine session (history lives in the session store, not a second
// format); priming rides the transient context like memory and
// space instructions — the charter (a file in the placed starforge
// module, so the admin owns the text; a built-in charter is the
// fallback), the brief in full, and the bound module's manifest +
// notes under a budget. Execution is the agent's normal tools under
// the gate — v1's browser execution contract, browser-held key, and
// per-turn iteration cap do not carry (the cap by the admin's
// standing ruling; the rest are tab-bound).
//
// Deleting a bench deletes bench data only — never the bound
// module's files (v1's rule, kept).

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { noteChange } from './versioning';

export const BENCH_ID_RE = /^[a-z0-9][a-z0-9-_]*$/;
const PRIMING_BUDGET = 16_000;

export interface Bench {
  id: string;
  title: string;
  /** The bound module's id ("<author>/<name>"), or null. */
  moduleId: string | null;
  /** The bench's engine session, once its first turn has run. */
  sessionId: string | null;
  createdAt: number;
  /** v1 identity (Fidelity Step 11): a glyph + a hex color, chosen at
   *  creation and editable after. Defaults are the forge's own. */
  icon: string;
  color: string;
  /** Archived benches sink in the rail; nothing else changes. */
  archived: boolean;
  /** Last bench activity (turn, brief edit, update) — the rail's
   *  relative time and the Recent-style ordering fact. */
  lastActiveAt: number;
}

export const BENCH_DEFAULT_ICON = '🔨';
export const BENCH_DEFAULT_COLOR = '#ffb24d';

function cleanIcon(value: unknown): string {
  const icon = String(value ?? '').trim().slice(0, 8);
  return icon || BENCH_DEFAULT_ICON;
}
function cleanColor(value: unknown): string {
  const color = String(value ?? '').trim();
  return /^#[0-9a-fA-F]{3,8}$/.test(color) ? color : BENCH_DEFAULT_COLOR;
}
/** Fill identity fields on records written before Step 11. */
function withIdentity(bench: Bench): Bench {
  return {
    ...bench,
    icon: bench.icon ? cleanIcon(bench.icon) : BENCH_DEFAULT_ICON,
    color: bench.color ? cleanColor(bench.color) : BENCH_DEFAULT_COLOR,
    archived: bench.archived === true,
    lastActiveAt: typeof bench.lastActiveAt === 'number' ? bench.lastActiveAt : bench.createdAt,
  };
}

const BUILTIN_CHARTER = [
  'You are working in Starforge, a workshop inside Constellation Agent 2.0.',
  'Each bench is one module project with its own persistent chat — you are in one.',
  'The bench brief below is the project\'s durable memory: what this is, decisions',
  'locked, next steps, open threads. Trust it, and keep it current: when a decision',
  'locks, a step completes, or scope changes, update the brief (the admin edits it',
  'in the Starforge page; you update it by writing benches/<id>/brief.md under',
  'starforge/ — condense on save, never just append forever).',
  'Module guidance lives in the authoring kit (authoring/development/SKILL.md) —',
  'read it before module work. Write private modules in L2; edit shipped product modules in place through validated system changesets (never fork _core).',
  'Verify every write by reading it back AND listing the module folder',
  '(a file can read back perfectly at the wrong path).',
].join('\n');

interface Registry { benches: Bench[] }

export class BenchesStore {
  readonly dir: string;
  private readonly dataDir: string;

  constructor(dataDir: string) {
    this.dataDir = dataDir;
    this.dir = path.join(dataDir, 'starforge');
  }

  private registryFile(): string {
    return path.join(this.dir, 'benches.json');
  }

  private readRegistry(): Registry {
    try {
      const parsed = JSON.parse(readFileSync(this.registryFile(), 'utf8')) as Registry;
      return { benches: Array.isArray(parsed.benches) ? parsed.benches : [] };
    } catch {
      return { benches: [] };
    }
  }

  private writeRegistry(reg: Registry): void {
    mkdirSync(this.dir, { recursive: true });
    const tmp = `${this.registryFile()}.tmp`;
    writeFileSync(tmp, JSON.stringify(reg, null, 2) + '\n');
    renameSync(tmp, this.registryFile());
    void noteChange(this.dataDir, 'starforge/benches.json', 'starforge registry');
  }

  list(): Bench[] {
    return this.readRegistry().benches.map(withIdentity);
  }

  get(id: string): Bench | null {
    if (!BENCH_ID_RE.test(id)) return null;
    const bench = this.readRegistry().benches.find((b) => b.id === id);
    return bench ? withIdentity(bench) : null;
  }

  create(title: string, icon?: unknown, color?: unknown): Bench {
    const clean = String(title || '').trim().slice(0, 120);
    if (!clean) throw new Error('a bench needs a title');
    const base = clean.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'bench';
    const reg = this.readRegistry();
    let id = base;
    let n = 2;
    while (reg.benches.some((b) => b.id === id)) id = `${base}-${n++}`;
    const now = Date.now();
    const bench: Bench = {
      id, title: clean, moduleId: null, sessionId: null, createdAt: now,
      icon: cleanIcon(icon), color: cleanColor(color), archived: false, lastActiveAt: now,
    };
    reg.benches.push(bench);
    this.writeRegistry(reg);
    mkdirSync(path.join(this.dir, 'benches', id), { recursive: true });
    writeFileSync(path.join(this.dir, 'benches', id, 'brief.md'), `# ${clean}\n\nWhat this is, decisions locked, next steps, open threads — the bench keeps this current.\n`);
    void noteChange(this.dataDir, `starforge/benches/${id}/brief.md`, 'starforge brief');
    return bench;
  }

  private setModule(reg: Registry, bench: Bench, moduleId: string | null): void {
    if (moduleId !== null) {
      if (!/^[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/.test(moduleId)) throw new Error('module id must look like <author>/<name>');
      const clash = reg.benches.find((b) => b.id !== bench.id && b.moduleId === moduleId);
      if (clash) throw new Error(`module ${moduleId} is already bound to bench ${clash.id}`);
    }
    bench.moduleId = moduleId;
  }

  /** Bind (or unbind, with null). One bench per module, one module
   *  per bench — v1's rule, enforced here. */
  bind(id: string, moduleId: string | null): Bench {
    const reg = this.readRegistry();
    const bench = reg.benches.find((b) => b.id === id);
    if (!bench) throw new Error('no such bench');
    this.setModule(reg, bench, moduleId);
    bench.lastActiveAt = Date.now();
    this.writeRegistry(reg);
    return withIdentity(bench);
  }

  /** The bench update door (Fidelity Step 11): rename in place,
   *  icon/color, archive/unarchive, and binding — one route, the
   *  same validations as create/bind. */
  update(id: string, patch: { title?: unknown; icon?: unknown; color?: unknown; archived?: unknown; moduleId?: string | null }): Bench {
    const reg = this.readRegistry();
    const bench = reg.benches.find((b) => b.id === id);
    if (!bench) throw new Error('no such bench');
    if (patch.title !== undefined) {
      const title = String(patch.title ?? '').trim().slice(0, 120);
      if (!title) throw new Error('a bench needs a title');
      bench.title = title;
    }
    if (patch.icon !== undefined) bench.icon = cleanIcon(patch.icon);
    if (patch.color !== undefined) bench.color = cleanColor(patch.color);
    if (patch.archived !== undefined) bench.archived = patch.archived === true;
    if (patch.moduleId !== undefined) this.setModule(reg, bench, patch.moduleId);
    bench.lastActiveAt = Date.now();
    this.writeRegistry(reg);
    return withIdentity(bench);
  }

  setSession(id: string, sessionId: string): void {
    const reg = this.readRegistry();
    const bench = reg.benches.find((b) => b.id === id);
    if (!bench) return;
    bench.lastActiveAt = Date.now();
    if (bench.sessionId === sessionId) { this.writeRegistry(reg); return; }
    bench.sessionId = sessionId;
    this.writeRegistry(reg);
  }

  /** Deletes bench data only — never the bound module's files. */
  remove(id: string): boolean {
    const reg = this.readRegistry();
    const next = reg.benches.filter((b) => b.id !== id);
    if (next.length === reg.benches.length) return false;
    this.writeRegistry({ benches: next });
    rmSync(path.join(this.dir, 'benches', id), { recursive: true, force: true });
    void noteChange(this.dataDir, `starforge/benches/${id}`, 'starforge bench removed');
    return true;
  }

  brief(id: string): string {
    try {
      return readFileSync(path.join(this.dir, 'benches', id, 'brief.md'), 'utf8');
    } catch {
      return '';
    }
  }

  setBrief(id: string, text: string): void {
    if (!this.get(id)) throw new Error('no such bench');
    const file = path.join(this.dir, 'benches', id, 'brief.md');
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, String(text ?? ''));
    void noteChange(this.dataDir, `starforge/benches/${id}/brief.md`, 'starforge brief');
    const reg = this.readRegistry();
    const bench = reg.benches.find((b) => b.id === id);
    if (bench) { bench.lastActiveAt = Date.now(); this.writeRegistry(reg); }
  }

  /** The priming text for a bench's turns, and a content-free note
   *  for the trail. Charter: the placed module's charter.md when it
   *  is readable (the admin owns the text), else the built-in. */
  priming(id: string): { text: string; note: string } | null {
    const bench = this.get(id);
    if (!bench) return null;
    let charter = BUILTIN_CHARTER;
    let charterSource = 'built-in';
    try {
      const fromModule = readFileSync(path.join(this.dataDir, 'modules', 'brauk', 'starforge', 'charter.md'), 'utf8').trim();
      if (fromModule) { charter = fromModule; charterSource = 'module charter.md'; }
    } catch { /* the built-in stands */ }
    const parts: string[] = [`[bench: ${bench.title}]`, charter];
    const brief = this.brief(id).trim();
    if (brief) parts.push(`[brief]\n${brief}`);
    if (bench.moduleId) {
      const [author, name] = bench.moduleId.split('/');
      const moduleDir = path.join(this.dataDir, 'modules', author, name);
      const bits: string[] = [`[bound module: ${bench.moduleId}]`];
      for (const file of ['module.yaml', 'AGENTS.md']) {
        try {
          const content = readFileSync(path.join(moduleDir, file), 'utf8').trim();
          if (content) bits.push(`--- ${file}\n${content}`);
        } catch { /* absent files are simply not primed */ }
      }
      parts.push(bits.join('\n'));
    }
    let text = parts.join('\n\n');
    if (text.length > PRIMING_BUDGET) text = `${text.slice(0, PRIMING_BUDGET)}\n[priming truncated at ${PRIMING_BUDGET} chars]`;
    return {
      text,
      note: `bench ${bench.id} · charter ${charterSource} · brief ${brief.length} chars · bound ${bench.moduleId ?? 'none'} · ${text.length} chars`,
    };
  }
}

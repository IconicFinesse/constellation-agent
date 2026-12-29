// The Dashboard store (Dashboard Makeover Step 2): the homepage's
// layout record. The dashboard is NOT a space — it is the homepage,
// built over time and treated with higher importance than disposable
// spaces (Brauk's amendment, 2026-12-17). Concretely, in this file:
// the record lives in its own home (<l1>/dashboard/layout.json),
// there is no delete operation, an existing layout is never
// auto-rewritten (the starter layout is seeded only when no layout
// exists), and every write versions through the same auto-commit
// path as everything else in the layer.
import * as fs from 'fs';
import * as path from 'path';
import { noteChange } from './versioning';
import type { DeclaredTile } from './modules';

export interface TilePlacement {
  /** Unique placement id within the layout. */
  instance: string;
  /** Tile type: "<author>/<name>:<tileId>". */
  type: string;
  /** Grid columns: 1, 2, or 4 (full row). Must be one of the type's
   *  declared spans. */
  span: number;
  hidden?: boolean;
}

export interface DashboardLayout {
  version: 1;
  tiles: TilePlacement[];
}

/** The starter layout: today's dashboard (0.70.0) re-expressed as
 *  tiles, in today's order. Seeded once, on first read of a habitat
 *  with no layout; from then on the record belongs to the user. */
export const STARTER_LAYOUT: DashboardLayout = {
  version: 1,
  tiles: [
    { instance: 'welcome', type: '_core/dashboard-welcome:welcome', span: 4 },
    { instance: 'spaces', type: '_core/spaces:spaces', span: 4 },
    { instance: 'launchpad', type: '_core/panels:launchpad', span: 4 },
    { instance: 'approvals', type: '_core/approvals:approvals', span: 2 },
    { instance: 'reference', type: '_core/reference:reference', span: 2 },
    { instance: 'space-atlas', type: 'brauk/space-atlas:space-atlas', span: 2 },
    { instance: 'memory-atlas', type: 'brauk/memory-atlas:memory-atlas', span: 2 },
    { instance: 'starlog', type: 'brauk/starlog:starlog', span: 2 },
    { instance: 'files', type: '_core/file-explorer:files', span: 2 },
    { instance: 'time-travel', type: '_core/time-travel:time-travel', span: 2 },
    { instance: 'documentation', type: '_core/documentation:documentation', span: 2 },
    { instance: 'skills', type: '_core/skills:skills', span: 2 },
  ],
};

const TYPE_RE = /^[a-z0-9_-]+\/[a-z0-9_-]+:[a-z][a-z0-9_-]*$/;
const INSTANCE_RE = /^[a-z][a-z0-9-]*$/;

export type TileRegistry = Map<string, DeclaredTile>;

// The registry source (setter injection, the setModuleTools pattern):
// server.ts wires this to the live module host so the core dashboard
// tools can validate without an import cycle through modules.ts.
let registrySource: (() => TileRegistry) | null = null;
export function setTileRegistrySource(fn: () => TileRegistry): void { registrySource = fn; }
export function currentTileRegistry(): TileRegistry { return registrySource ? registrySource() : new Map(); }

/** Build the registry from module infos: type string → declaration. */
export function tileRegistry(infos: { id: string; tiles: DeclaredTile[] }[]): TileRegistry {
  const reg: TileRegistry = new Map();
  for (const info of infos) {
    for (const t of info.tiles) reg.set(`${info.id}:${t.id}`, t);
  }
  return reg;
}

/** Validate a layout against the registry. Returns an error string,
 *  or null when the layout is sound. */
export function validateLayout(layout: unknown, registry: TileRegistry): string | null {
  if (typeof layout !== 'object' || layout === null) return 'layout is not an object';
  const l = layout as DashboardLayout;
  if (l.version !== 1) return 'layout version must be 1';
  if (!Array.isArray(l.tiles)) return 'layout tiles must be a list';
  const seen = new Set<string>();
  const seenTypes = new Set<string>();
  for (const t of l.tiles) {
    if (typeof t !== 'object' || t === null) return 'each tile placement must be an object';
    if (typeof t.instance !== 'string' || !INSTANCE_RE.test(t.instance)) return `tile instance id invalid: "${String(t.instance)}"`;
    if (seen.has(t.instance)) return `tile instance duplicated: "${t.instance}"`;
    seen.add(t.instance);
    if (typeof t.type === 'string') {
      // One placement per tile type (framework rule for v1: every
      // shipped type is a singleton surface; a future multi-instance
      // tile can relax this with a manifest flag).
      if (seenTypes.has(t.type)) return `tile type placed more than once: "${t.type}"`;
      seenTypes.add(t.type);
    }
    if (typeof t.type !== 'string' || !TYPE_RE.test(t.type)) return `tile type invalid: "${String(t.type)}"`;
    const decl = registry.get(t.type);
    if (!decl) return `tile type not registered: "${t.type}"`;
    if (!decl.spans.includes(t.span)) return `tile ${t.type}: span ${String(t.span)} not declared (declared: ${decl.spans.join(', ')})`;
    if (t.hidden !== undefined && typeof t.hidden !== 'boolean') return `tile ${t.instance}: hidden must be a boolean`;
  }
  return null;
}

function layoutFile(dataDir: string): string {
  return path.join(dataDir, 'dashboard', 'layout.json');
}

/** Read the layout, seeding the starter layout when none exists.
 *  Seeding is the ONLY automatic write this store ever makes, and it
 *  happens exactly once in a habitat's life. */
export function readLayout(dataDir: string): DashboardLayout {
  const file = layoutFile(dataDir);
  if (!fs.existsSync(file)) {
    writeLayoutRaw(dataDir, STARTER_LAYOUT, 'dashboard seed');
    return structuredClone(STARTER_LAYOUT);
  }
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as DashboardLayout;
  if (typeof parsed !== 'object' || parsed === null || parsed.version !== 1 || !Array.isArray(parsed.tiles)) {
    throw new Error('dashboard layout is corrupt (not a version-1 layout) — restore it from Time Travel');
  }
  return parsed;
}

function writeLayoutRaw(dataDir: string, layout: DashboardLayout, what: string): void {
  const file = layoutFile(dataDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(layout, null, 2) + '\n');
  fs.renameSync(tmp, file);
  noteChange(dataDir, 'dashboard/layout.json', what);
}

/** Validate and persist a layout. Throws with the validation error. */
export function writeLayout(dataDir: string, layout: DashboardLayout, registry: TileRegistry): DashboardLayout {
  const err = validateLayout(layout, registry);
  if (err) throw new Error(err);
  writeLayoutRaw(dataDir, layout, 'dashboard write');
  return layout;
}

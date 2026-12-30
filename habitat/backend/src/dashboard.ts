// The Desktop store (0.110.0; formerly the Dashboard store): the protected
// homepage's layout record. Desktop is NOT a space — it is the homepage,
// built over time and treated with higher importance than disposable spaces.
// Concretely, in this file: the record lives in its own home
// (<l1>/dashboard/layout.json), there is no delete operation, an existing
// layout is never auto-rewritten (only an explicit v1→v2 migration runs when
// a legacy record is read), and every write versions through the same
// auto-commit path as everything else in the layer. Time Travel therefore
// retains the pre-migration record.
import * as fs from 'fs';
import * as path from 'path';
import { noteChange } from './versioning';
import type { DeclaredWidget } from './modules';

/** One Desktop widget placement (layout schema version 2). */
export interface WidgetPlacement {
  /** Stable instance id within the Desktop layout. */
  instance: string;
  /** Widget type: "<author>/<name>:<widgetId>". */
  type: string;
  /** Grid columns: 1, 2, or 4 (full row). Must be one of the type's declared spans. */
  span: number;
  hidden?: boolean;
  /** Per-instance configuration; keys/types validated against the widget declaration. */
  config?: Record<string, unknown>;
}

/** One pinned application shortcut on the Desktop. */
export interface DesktopShortcut {
  /** Stable shortcut id; unique across the Desktop layout. */
  id: string;
  /** Application module id: "<author>/<name>". */
  app: string;
  /** Optional display title override; defaults to the application title. */
  title?: string;
  /** Pinned shortcuts appear on the Desktop surface; unpinned remain editable. Default true. */
  pinned?: boolean;
}

export interface DesktopLayout {
  version: 2;
  widgets: WidgetPlacement[];
  shortcuts: DesktopShortcut[];
}

/** Legacy v1 shape, accepted only by the explicit migration path. */
export interface LegacyDashboardLayout {
  version: 1;
  tiles: Omit<WidgetPlacement, 'config'>[];
}

export type DashboardLayout = DesktopLayout;
export type TilePlacement = WidgetPlacement;

/** Read the starter layout from the editable product tree (or the dev-tree
 *  copy in tests). Fresh habitats get this once; existing layouts are never
 *  overwritten. */
export function starterLayout(dataDir: string): DesktopLayout {
  const candidates = [path.join(dataDir, 'system', 'starter', 'dashboard', 'layout.json')];
  let up = __dirname;
  for (let i = 0; i < 6; i++) {
    candidates.push(path.join(up, 'starter', 'dashboard', 'layout.json'));
    up = path.dirname(up);
  }
  const file = candidates.find((p) => fs.existsSync(p));
  if (!file) throw new Error('starter desktop layout is missing from L1');
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { version?: unknown };
  if (typeof parsed === 'object' && parsed !== null && parsed.version === 1) {
    return migrateLegacyLayout(parsed as LegacyDashboardLayout);
  }
  if (typeof parsed !== 'object' || parsed === null || parsed.version !== 2 || !Array.isArray((parsed as DesktopLayout).widgets) || !Array.isArray((parsed as DesktopLayout).shortcuts)) {
    throw new Error('starter desktop layout is not a version-2 layout');
  }
  return parsed as DesktopLayout;
}

const TYPE_RE = /^[a-z0-9_-]+\/[a-z0-9_-]+:[a-z][a-z0-9_-]*$/;
const APP_RE = /^[a-z0-9_-]+\/[a-z0-9_-]+$/;
const INSTANCE_RE = /^[a-z][a-z0-9-]*$/;

export type TileRegistry = Map<string, DeclaredWidget>;
export type WidgetRegistry = TileRegistry;
export interface DesktopAppInfo { title: string; icon: string }
export type ApplicationRegistry = Map<string, DesktopAppInfo>;

// The registry sources (setter injection, the setModuleTools pattern):
// server.ts wires these to the live module host so the core Desktop tools
// can validate without an import cycle through modules.ts.
let registrySource: (() => TileRegistry) | null = null;
let appRegistrySource: (() => ApplicationRegistry) | null = null;
export function setTileRegistrySource(fn: () => TileRegistry): void { registrySource = fn; }
export function currentTileRegistry(): TileRegistry { return registrySource ? registrySource() : new Map(); }
export function setApplicationRegistrySource(fn: () => ApplicationRegistry): void { appRegistrySource = fn; }
export function currentApplicationRegistry(): ApplicationRegistry { return appRegistrySource ? appRegistrySource() : new Map(); }

/** Build the widget registry from module infos: type string → declaration. */
export function tileRegistry(infos: { id: string; widgets: DeclaredWidget[] }[]): TileRegistry {
  const reg: TileRegistry = new Map();
  for (const info of infos) {
    for (const w of info.widgets) reg.set(`${info.id}:${w.id}`, w);
  }
  return reg;
}

/** Build the application registry from module infos: app id → presentation. */
export function applicationRegistry(infos: { id: string; title: string; icon: string; shell?: { application: boolean } }[]): ApplicationRegistry {
  const reg: ApplicationRegistry = new Map();
  for (const info of infos) {
    if (info.shell?.application) reg.set(info.id, { title: info.title, icon: info.icon });
  }
  return reg;
}

/** Explicit v1 → v2 migration. Preserves instance ids, widget types, spans,
 *  hidden state, and ordering exactly; adds no shortcuts and no config. */
export function migrateLegacyLayout(legacy: LegacyDashboardLayout): DesktopLayout {
  if (typeof legacy !== 'object' || legacy === null || legacy.version !== 1 || !Array.isArray(legacy.tiles)) {
    throw new Error('dashboard layout is corrupt (not a version-1 layout) — restore it from Time Travel');
  }
  const widgets: WidgetPlacement[] = legacy.tiles.map((t) => {
    if (typeof t !== 'object' || t === null) throw new Error('dashboard layout is corrupt (tile placement is not an object) — restore it from Time Travel');
    const placement: WidgetPlacement = { instance: t.instance, type: t.type, span: t.span };
    if (t.hidden !== undefined) placement.hidden = t.hidden;
    return placement;
  });
  return { version: 2, widgets, shortcuts: [] };
}

function validateConfigValue(type: DeclaredWidget['config'][number]['type'], value: unknown, options?: string[]): string | null {
  if (type === 'toggle') return typeof value === 'boolean' ? null : 'must be true or false';
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value) ? null : 'must be a finite number';
  if (typeof value !== 'string') return 'must be a string';
  if (type === 'select' && options && !options.includes(value)) return `must be one of: ${options.join(', ')}`;
  return null;
}

/** Validate a placement's config against the widget declaration. */
export function validateWidgetConfig(config: unknown, decl: DeclaredWidget, instance: string): string | null {
  if (config === undefined) return null;
  if (typeof config !== 'object' || config === null || Array.isArray(config)) return `widget ${instance}: config must be an object`;
  const fields = new Map(decl.config.map((f) => [f.key, f]));
  for (const key of Object.keys(config as Record<string, unknown>)) {
    const field = fields.get(key);
    if (!field) return `widget ${instance}: unknown config key "${key}"`;
    const err = validateConfigValue(field.type, (config as Record<string, unknown>)[key], field.options);
    if (err) return `widget ${instance}: config "${key}" ${err}`;
  }
  return null;
}

/** Validate a Desktop layout against the widget registry and, when supplied,
 *  the loaded application registry. Returns an error string, or null when the
 *  layout is sound. */
export function validateLayout(layout: unknown, registry: TileRegistry, apps?: ApplicationRegistry): string | null {
  if (typeof layout !== 'object' || layout === null) return 'layout is not an object';
  const l = layout as Partial<DesktopLayout>;
  if (l.version !== 2) return 'layout version must be 2';
  if (!Array.isArray(l.widgets)) return 'layout widgets must be a list';
  if (!Array.isArray(l.shortcuts)) return 'layout shortcuts must be a list';
  const seen = new Set<string>();
  const seenSingleTypes = new Set<string>();
  for (const t of l.widgets) {
    if (typeof t !== 'object' || t === null) return 'each widget placement must be an object';
    if (typeof t.instance !== 'string' || !INSTANCE_RE.test(t.instance)) return `widget instance id invalid: "${String(t.instance)}"`;
    if (seen.has(t.instance)) return `widget instance duplicated: "${t.instance}"`;
    seen.add(t.instance);
    if (typeof t.type !== 'string' || !TYPE_RE.test(t.type)) return `widget type invalid: "${String(t.type)}"`;
    const decl = registry.get(t.type);
    if (!decl) return `widget type not registered: "${t.type}"`;
    if (typeof t.span !== 'number' || !decl.spans.includes(t.span)) return `widget ${t.type}: span ${String(t.span)} not declared (declared: ${decl.spans.join(', ')})`;
    if (t.hidden !== undefined && typeof t.hidden !== 'boolean') return `widget ${t.instance}: hidden must be a boolean`;
    if (decl.multiple === false) {
      if (seenSingleTypes.has(t.type)) return `widget type is single-instance and already placed: "${t.type}"`;
      seenSingleTypes.add(t.type);
    }
    const configErr = validateWidgetConfig(t.config, decl, t.instance);
    if (configErr) return configErr;
  }
  for (const s of l.shortcuts) {
    if (typeof s !== 'object' || s === null) return 'each desktop shortcut must be an object';
    if (typeof s.id !== 'string' || !INSTANCE_RE.test(s.id)) return `shortcut id invalid: "${String(s.id)}"`;
    if (seen.has(s.id)) return `shortcut id duplicated: "${s.id}"`;
    seen.add(s.id);
    if (typeof s.app !== 'string' || !APP_RE.test(s.app)) return `shortcut app invalid: "${String(s.app)}"`;
    if (apps && !apps.has(s.app)) return `shortcut app is not a loaded application: "${s.app}"`;
    if (s.title !== undefined && (typeof s.title !== 'string' || !s.title)) return `shortcut ${s.id}: title must be a non-empty string`;
    if (s.pinned !== undefined && typeof s.pinned !== 'boolean') return `shortcut ${s.id}: pinned must be a boolean`;
  }
  return null;
}

function layoutFile(dataDir: string): string {
  return path.join(dataDir, 'dashboard', 'layout.json');
}

/** Read the layout, seeding the starter layout when none exists and
 *  migrating a legacy version-1 Dashboard record once. Seeding and the
 *  explicit v1→v2 migration are the only automatic writes this store makes;
 *  an existing v2 record is never rewritten. */
export function readLayout(dataDir: string): DesktopLayout {
  const file = layoutFile(dataDir);
  if (!fs.existsSync(file)) {
    const starter = starterLayout(dataDir);
    writeLayoutRaw(dataDir, starter, 'desktop seed');
    return structuredClone(starter);
  }
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { version?: unknown; widgets?: unknown; shortcuts?: unknown; tiles?: unknown };
  if (typeof parsed === 'object' && parsed !== null && parsed.version === 1 && Array.isArray(parsed.tiles)) {
    const migrated = migrateLegacyLayout(parsed as unknown as LegacyDashboardLayout);
    writeLayoutRaw(dataDir, migrated, 'desktop migrate v1 -> v2');
    return migrated;
  }
  if (typeof parsed !== 'object' || parsed === null || parsed.version !== 2 || !Array.isArray(parsed.widgets) || !Array.isArray(parsed.shortcuts)) {
    const version = typeof parsed === 'object' && parsed !== null ? (parsed as { version?: unknown }).version : undefined;
    if (typeof version === 'number' && version > 2) {
      throw new Error(`desktop layout version ${version} is newer than this habitat supports (2) — left untouched`);
    }
    throw new Error('dashboard layout is corrupt (not a version-2 Desktop layout) — restore it from Time Travel');
  }
  return parsed as DesktopLayout;
}

function writeLayoutRaw(dataDir: string, layout: DesktopLayout, what: string): void {
  const file = layoutFile(dataDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(layout, null, 2) + '\n');
  fs.renameSync(tmp, file);
  noteChange(dataDir, 'dashboard/layout.json', what);
}

/** Validate and persist a Desktop layout. Throws with the validation error. */
export function writeLayout(dataDir: string, layout: DesktopLayout, registry: TileRegistry, apps?: ApplicationRegistry): DesktopLayout {
  const err = validateLayout(layout, registry, apps);
  if (err) throw new Error(err);
  writeLayoutRaw(dataDir, layout, 'desktop write');
  return layout;
}

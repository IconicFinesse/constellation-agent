import fs from 'node:fs';
import path from 'node:path';
import { parseYaml } from './yaml';
import { noteChange } from './versioning';

// Spaces (Phase 3 Step 1; Constellation OS Item 4 schema v2).
//
// A space is a FOLDER in the private layer — spaces/<id>/space.yaml +
// spaces/<id>/widgets/<wid>.yaml|.ts — identity is the path, exactly as
// v1 had it. Schema v2 is a versioned surface/layout model: every widget
// file, module widget, and full app placed in a Space is a surface
// instance carrying an id, owner, kind, layout-mode placements, optional
// presentation/config, and the Space's focused surface. The legacy
// `layout:` map remains readable/writable aliasing the canvas placement
// of each surface, so v1 Spaces migrate to Canvas without moving a
// single card. Unknown future schema versions are refused untouched.

export const SPACE_ID_RE = /^[a-z0-9][a-z0-9-_]*$/;
export const SPACE_SCHEMA_VERSION = 2;
export const SPACE_MODES = ['canvas', 'focus', 'tiling'] as const;
export type SpaceLayoutMode = (typeof SPACE_MODES)[number];
export const SPACE_SURFACE_KINDS = ['app', 'module-widget', 'space-native-widget'] as const;
export type SpaceSurfaceKind = (typeof SPACE_SURFACE_KINDS)[number];
export const MODULE_ID_RE = /^[a-z0-9_-]+\/[a-z0-9_-]+$/;

export interface SpaceSummary { id: string; title: string; icon: string; color: string; widgetCount: number; updatedAt: number }
export interface WidgetDescriptor { id: string; kind: 'yaml' | 'code'; meta: Record<string, unknown> }

export interface WidgetLayout { position?: string; size?: string; minimized?: boolean }

export interface CanvasPlacement extends WidgetLayout {}
export interface FocusPlacement { order?: number }
export interface TilingPlacement { slot?: number; span?: number }

export interface SpaceSurfacePlacements {
  canvas?: CanvasPlacement;
  focus?: FocusPlacement;
  tiling?: TilingPlacement;
}

export interface SpaceSurfacePresentation {
  title?: string;
  minimized?: boolean;
}

/** One surface instance inside a Space (schema v2). `instance` is unique
 *  inside the Space; `owner` is `space` for a native widgets/<id> file or a
 *  loaded module id (`<author>/<name>`) for an app or module widget. */
export interface SpaceSurface {
  instance: string;
  owner: string;
  kind: SpaceSurfaceKind;
  /** Module widget id when kind is module-widget (`<owner>:<widgetId>`). */
  widgetId?: string;
  presentation?: SpaceSurfacePresentation;
  config?: Record<string, unknown>;
  placement?: SpaceSurfacePlacements;
}

export interface SpaceFull {
  id: string; title: string; icon: string; color: string; instructions: string;
  order: string[]; widgets: WidgetDescriptor[]; layout: Record<string, WidgetLayout>;
  version: 2;
  mode: SpaceLayoutMode;
  focused: string | null;
  surfaces: SpaceSurface[];
}

interface ModuleSurfaceInfo {
  id: string;
  instances?: 'multi' | 'singleton';
  widgets?: { id: string; multiple?: boolean }[];
}
export interface SpacesStoreOptions {
  /** Live module metadata for singleton/multi-instance validation. */
  modules?: () => ModuleSurfaceInfo[];
}

interface SpaceFields {
  title: string; icon: string; color: string; instructions: string;
  widget_order: string[]; layout: Record<string, WidgetLayout>;
  version: 2; mode: SpaceLayoutMode; focused: string | null; surfaces: SpaceSurface[];
}

const DEFAULTS: SpaceFields = {
  title: '', icon: 'space_dashboard', color: '#94bcff', instructions: '',
  widget_order: [], layout: {}, version: 2, mode: 'canvas', focused: null, surfaces: [],
};

const INSTANCE_RE = /^[a-z0-9][a-z0-9-_]*$/;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function isMode(v: unknown): v is SpaceLayoutMode {
  return typeof v === 'string' && (SPACE_MODES as readonly string[]).includes(v);
}
function isKind(v: unknown): v is SpaceSurfaceKind {
  return typeof v === 'string' && (SPACE_SURFACE_KINDS as readonly string[]).includes(v);
}

function parseCanvasPlacement(raw: unknown): CanvasPlacement {
  if (!isPlainObject(raw)) return {};
  const entry: CanvasPlacement = {};
  if (typeof raw.position === 'string') entry.position = raw.position;
  if (typeof raw.size === 'string') entry.size = raw.size;
  if (raw.minimized === true) entry.minimized = true;
  return entry;
}
function hasPlacement(p: CanvasPlacement): boolean {
  return Boolean(p.position || p.size || p.minimized);
}

function parseLayout(raw: unknown): Record<string, WidgetLayout> {
  if (!isPlainObject(raw)) return {};
  const out: Record<string, WidgetLayout> = {};
  for (const [wid, value] of Object.entries(raw)) {
    const entry = parseCanvasPlacement(value);
    if (hasPlacement(entry)) out[wid] = entry;
  }
  return out;
}

function parsePlacements(raw: unknown): SpaceSurfacePlacements {
  if (!isPlainObject(raw)) return {};
  const out: SpaceSurfacePlacements = {};
  const canvas = parseCanvasPlacement(raw.canvas);
  if (hasPlacement(canvas)) out.canvas = canvas;
  if (isPlainObject(raw.focus)) {
    const focus: FocusPlacement = {};
    if (typeof raw.focus.order === 'number' && Number.isFinite(raw.focus.order)) focus.order = raw.focus.order;
    if (focus.order !== undefined) out.focus = focus;
  }
  if (isPlainObject(raw.tiling)) {
    const tiling: TilingPlacement = {};
    if (typeof raw.tiling.slot === 'number' && Number.isInteger(raw.tiling.slot) && raw.tiling.slot >= 0) tiling.slot = raw.tiling.slot;
    if (typeof raw.tiling.span === 'number' && Number.isInteger(raw.tiling.span) && raw.tiling.span >= 1 && raw.tiling.span <= 4) tiling.span = raw.tiling.span;
    if (tiling.slot !== undefined || tiling.span !== undefined) out.tiling = tiling;
  }
  return out;
}

function parsePresentation(raw: unknown): SpaceSurfacePresentation | undefined {
  if (!isPlainObject(raw)) return undefined;
  const out: SpaceSurfacePresentation = {};
  if (typeof raw.title === 'string' && raw.title.trim()) out.title = raw.title.slice(0, 120);
  if (raw.minimized === true) out.minimized = true;
  return Object.keys(out).length ? out : undefined;
}

function parseConfig(raw: unknown): Record<string, unknown> | undefined {
  if (!isPlainObject(raw)) return undefined;
  try {
    const text = JSON.stringify(raw);
    if (text.length > 16_000) return undefined;
    const cloned = JSON.parse(text) as unknown;
    return isPlainObject(cloned) ? cloned : undefined;
  } catch { return undefined; }
}

function parseSurface(raw: unknown): SpaceSurface | null {
  if (!isPlainObject(raw)) return null;
  const instance = raw.instance;
  if (typeof instance !== 'string' || !INSTANCE_RE.test(instance)) return null;
  const kind = raw.kind;
  if (!isKind(kind)) return null;
  const owner = raw.owner;
  if (typeof owner !== 'string') return null;
  if (kind === 'space-native-widget') {
    if (owner !== 'space') return null;
  } else if (!MODULE_ID_RE.test(owner)) return null;
  const surface: SpaceSurface = { instance, owner, kind };
  if (kind === 'module-widget') {
    if (typeof raw.widgetId !== 'string' || !/^[a-z][a-z0-9_-]*$/.test(raw.widgetId)) return null;
    surface.widgetId = raw.widgetId;
  } else if (raw.widgetId !== undefined) {
    return null;
  }
  const presentation = parsePresentation(raw.presentation);
  if (presentation) surface.presentation = presentation;
  const config = parseConfig(raw.config);
  if (config) surface.config = config;
  const placement = parsePlacements(raw.placement);
  if (Object.keys(placement).length) surface.placement = placement;
  return surface;
}

/** Structural validation for one surface input (owned by a Space). Returns
 *  an error string or null. Module existence/singleton checks live in
 *  validateSurfaceForModules. */
export function validateSpaceSurface(raw: unknown): string | null {
  if (!isPlainObject(raw)) return 'surface must be an object';
  for (const key of Object.keys(raw)) {
    if (!['instance', 'owner', 'kind', 'widgetId', 'presentation', 'config', 'placement'].includes(key)) {
      return `surface has unknown field "${key}"`;
    }
  }
  const instance = typeof raw.instance === 'string' ? raw.instance : '';
  if (!INSTANCE_RE.test(instance)) return `surface instance id invalid: "${String(raw.instance)}"`;
  if (!isKind(raw.kind)) return `surface kind must be app|module-widget|space-native-widget`;
  if (typeof raw.owner !== 'string' || !raw.owner) return 'surface owner required';
  if (raw.kind === 'space-native-widget') {
    if (raw.owner !== 'space') return 'space-native-widget owner must be "space"';
    if (raw.widgetId !== undefined) return 'space-native-widget must not have widgetId';
  } else {
    if (!MODULE_ID_RE.test(raw.owner)) return `surface owner invalid: "${raw.owner}" (expected <author>/<name>)`;
    if (raw.kind === 'module-widget') {
      if (typeof raw.widgetId !== 'string' || !/^[a-z][a-z0-9_-]*$/.test(raw.widgetId)) return 'module-widget requires a valid widgetId';
    } else if (raw.widgetId !== undefined) {
      return 'app surface must not have widgetId';
    }
  }
  if (raw.presentation !== undefined) {
    if (!isPlainObject(raw.presentation)) return 'surface presentation must be an object';
    for (const key of Object.keys(raw.presentation)) {
      if (key !== 'title' && key !== 'minimized') return `surface presentation has unknown field "${key}"`;
    }
    if (raw.presentation.title !== undefined && typeof raw.presentation.title !== 'string') return 'surface presentation.title must be a string';
    if (raw.presentation.minimized !== undefined && typeof raw.presentation.minimized !== 'boolean') return 'surface presentation.minimized must be true or false';
  }
  if (raw.config !== undefined) {
    if (!isPlainObject(raw.config)) return 'surface config must be an object';
    if (JSON.stringify(raw.config).length > 16_000) return 'surface config is too large (16 KB max)';
  }
  if (raw.placement !== undefined) {
    if (!isPlainObject(raw.placement)) return 'surface placement must be an object';
    for (const key of Object.keys(raw.placement)) {
      if (key !== 'canvas' && key !== 'focus' && key !== 'tiling') return `surface placement has unknown mode "${key}"`;
    }
    if (raw.placement.canvas !== undefined) {
      if (!isPlainObject(raw.placement.canvas)) return 'canvas placement must be an object';
      for (const key of Object.keys(raw.placement.canvas)) {
        if (!['position', 'size', 'minimized'].includes(key)) return `canvas placement has unknown field "${key}"`;
      }
      if (raw.placement.canvas.position !== undefined && typeof raw.placement.canvas.position !== 'string') return 'canvas placement.position must be a string';
      if (raw.placement.canvas.size !== undefined && typeof raw.placement.canvas.size !== 'string') return 'canvas placement.size must be a string';
      if (raw.placement.canvas.minimized !== undefined && typeof raw.placement.canvas.minimized !== 'boolean') return 'canvas placement.minimized must be true or false';
    }
    if (raw.placement.focus !== undefined) {
      if (!isPlainObject(raw.placement.focus)) return 'focus placement must be an object';
      for (const key of Object.keys(raw.placement.focus)) {
        if (key !== 'order') return `focus placement has unknown field "${key}"`;
      }
      if (raw.placement.focus.order !== undefined && (typeof raw.placement.focus.order !== 'number' || !Number.isFinite(raw.placement.focus.order))) return 'focus placement.order must be a number';
    }
    if (raw.placement.tiling !== undefined) {
      if (!isPlainObject(raw.placement.tiling)) return 'tiling placement must be an object';
      for (const key of Object.keys(raw.placement.tiling)) {
        if (key !== 'slot' && key !== 'span') return `tiling placement has unknown field "${key}"`;
      }
      if (raw.placement.tiling.slot !== undefined && (typeof raw.placement.tiling.slot !== 'number' || !Number.isInteger(raw.placement.tiling.slot) || raw.placement.tiling.slot < 0)) return 'tiling placement.slot must be a non-negative integer';
      if (raw.placement.tiling.span !== undefined && (typeof raw.placement.tiling.span !== 'number' || !Number.isInteger(raw.placement.tiling.span) || raw.placement.tiling.span < 1 || raw.placement.tiling.span > 4)) return 'tiling placement.span must be 1..4';
    }
  }
  return null;
}

/** Validate module ownership and singleton/multi-instance declarations for
 *  a surface against the loaded module catalog. */
export function validateSurfaceForModules(surface: SpaceSurface, existing: SpaceSurface[], modules: ModuleSurfaceInfo[]): string | null {
  if (surface.kind === 'space-native-widget') return null;
  const mod = modules.find((m) => m.id === surface.owner);
  if (!mod) return `surface owner module is not loaded: "${surface.owner}"`;
  const others = existing.filter((s) => s.instance !== surface.instance);
  if (surface.kind === 'module-widget') {
    const decl = (mod.widgets ?? []).find((w) => w.id === surface.widgetId);
    if (!decl) return `module ${surface.owner} does not declare widget "${surface.widgetId}"`;
    if (decl.multiple === false && others.some((s) => s.kind === 'module-widget' && s.owner === surface.owner && s.widgetId === surface.widgetId)) {
      return `widget ${surface.owner}:${surface.widgetId} is single-instance and already placed`;
    }
    return null;
  }
  if (mod.instances === 'singleton' && others.some((s) => s.kind === 'app' && s.owner === surface.owner)) {
    return `application ${surface.owner} is declared singleton and already placed in this space`;
  }
  return null;
}

function canvasOf(surface: SpaceSurface): CanvasPlacement {
  return surface.placement?.canvas ?? {};
}

function withCanvas(surface: SpaceSurface, canvas: CanvasPlacement): SpaceSurface {
  const placement: SpaceSurfacePlacements = { ...(surface.placement ?? {}) };
  if (hasPlacement(canvas)) placement.canvas = canvas; else delete placement.canvas;
  const next: SpaceSurface = { ...surface };
  if (Object.keys(placement).length) next.placement = placement; else delete next.placement;
  return next;
}

function deriveLegacySurfaces(widgetOrder: string[], widgetIds: string[], layout: Record<string, WidgetLayout>): SpaceSurface[] {
  const ordered = [...widgetOrder.filter((w) => widgetIds.includes(w)), ...widgetIds.filter((w) => !widgetOrder.includes(w)).sort()];
  return ordered.map((wid) => {
    const surface: SpaceSurface = { instance: wid, owner: 'space', kind: 'space-native-widget' };
    const canvas = layout[wid];
    if (canvas && hasPlacement(canvas)) surface.placement = { canvas: { ...canvas } };
    return surface;
  });
}

function syncNativeSurfaces(surfaces: SpaceSurface[], widgetOrder: string[], widgetIds: string[], layout: Record<string, WidgetLayout>): SpaceSurface[] {
  const known = new Set(widgetIds);
  const cleaned = surfaces
    .filter((s) => s.kind !== 'space-native-widget' || known.has(s.instance))
    .map((s) => {
      if (s.kind !== 'space-native-widget') return s;
      if (s.placement?.canvas) return s;
      const canvas = layout[s.instance];
      return canvas && hasPlacement(canvas) ? withCanvas(s, { ...canvas }) : s;
    });
  const present = new Set(cleaned.filter((s) => s.kind === 'space-native-widget').map((s) => s.instance));
  const missing = [...widgetOrder.filter((w) => known.has(w) && !present.has(w)), ...widgetIds.filter((w) => !present.has(w) && !widgetOrder.includes(w)).sort()];
  for (const wid of missing) {
    const surface: SpaceSurface = { instance: wid, owner: 'space', kind: 'space-native-widget' };
    const canvas = layout[wid];
    if (canvas && hasPlacement(canvas)) surface.placement = { canvas: { ...canvas } };
    cleaned.push(surface);
  }
  // Every surface must be a real native widget file or a declared module surface.
  const unique: SpaceSurface[] = [];
  const seen = new Set<string>();
  for (const s of cleaned) {
    if (seen.has(s.instance)) continue;
    seen.add(s.instance);
    unique.push(s);
  }
  return unique;
}

function canvasLayoutFromSurfaces(surfaces: SpaceSurface[]): Record<string, WidgetLayout> {
  const out: Record<string, WidgetLayout> = {};
  for (const s of surfaces) {
    const c = canvasOf(s);
    if (hasPlacement(c)) out[s.instance] = { ...c };
  }
  return out;
}

function serializeSpace(f: SpaceFields): string {
  const lines = [
    `version: ${SPACE_SCHEMA_VERSION}`,
    `title: ${JSON.stringify(f.title)}`,
    `icon: ${JSON.stringify(f.icon)}`,
    `color: ${JSON.stringify(f.color)}`,
    `instructions: ${JSON.stringify(f.instructions)}`,
    'widget_order:',
    ...f.widget_order.map((w) => `  - ${w}`),
  ];
  const layoutIds = Object.keys(f.layout).sort();
  if (layoutIds.length) {
    lines.push('layout:');
    for (const wid of layoutIds) {
      lines.push(`  ${wid}:`);
      if (f.layout[wid].position) lines.push(`    position: ${JSON.stringify(f.layout[wid].position)}`);
      if (f.layout[wid].size) lines.push(`    size: ${JSON.stringify(f.layout[wid].size)}`);
      if (f.layout[wid].minimized) lines.push(`    minimized: true`);
    }
  } else {
    lines.push('layout: {}');
  }
  lines.push(`mode: ${f.mode}`);
  lines.push(`focused: ${f.focused === null ? 'null' : JSON.stringify(f.focused)}`);
  lines.push(`surfaces: ${JSON.stringify(f.surfaces)}`);
  return lines.join('\n') + '\n';
}

/** Validate a space.yaml's schema version before import/write: future
 *  versions are refused (never silently downgraded or overwritten). */
export function validateSpaceYamlSchema(text: string): { version: number; error: string | null } {
  let parsed: Record<string, unknown>;
  try { parsed = parseYaml(text); } catch (err) {
    return { version: 0, error: `space.yaml does not parse: ${err instanceof Error ? err.message : 'invalid'}` };
  }
  const rawVersion = parsed.version;
  const version = typeof rawVersion === 'number' ? rawVersion : 1;
  if (typeof rawVersion === 'number' && (!Number.isInteger(rawVersion) || rawVersion < 1)) {
    return { version, error: `space.yaml schema version invalid: ${String(rawVersion)}` };
  }
  if (version > SPACE_SCHEMA_VERSION) {
    return { version, error: `space schema version ${version} is newer than this habitat supports (${SPACE_SCHEMA_VERSION}) — left untouched` };
  }
  if (version === 2) {
    if (parsed.surfaces !== undefined && !Array.isArray(parsed.surfaces)) return { version, error: 'space.yaml surfaces must be a list' };
    if (parsed.mode !== undefined && !isMode(parsed.mode) && parsed.layout_mode === undefined) return { version, error: 'space.yaml mode must be canvas|focus|tiling' };
  }
  return { version, error: null };
}

export class SpacesStore {
  constructor(private dataDir: string, private opts: SpacesStoreOptions = {}) {}

  private root(): string { return path.join(this.dataDir, 'spaces'); }

  private spaceDir(id: string): string | null {
    if (!SPACE_ID_RE.test(id)) return null;
    return path.join(this.root(), id);
  }

  private widgetIds(id: string): string[] {
    const dir = this.spaceDir(id);
    if (!dir) return [];
    const wdir = path.join(dir, 'widgets');
    if (!fs.existsSync(wdir)) return [];
    return fs.readdirSync(wdir)
      .filter((f) => f.endsWith('.yaml') || f.endsWith('.ts'))
      .map((f) => f.replace(/\.(yaml|ts)$/, ''));
  }

  private readFields(id: string): SpaceFields | null {
    const dir = this.spaceDir(id);
    if (!dir) return null;
    const file = path.join(dir, 'space.yaml');
    if (!fs.existsSync(file)) return null;
    const text = fs.readFileSync(file, 'utf8');
    const parsed = parseYaml(text) as Record<string, unknown>;
    const rawVersion = parsed.version;
    const version = typeof rawVersion === 'number' ? rawVersion : 1;
    if (typeof rawVersion === 'number' && version > SPACE_SCHEMA_VERSION) {
      throw new Error(`space schema version ${version} is newer than this habitat supports (${SPACE_SCHEMA_VERSION}) — left untouched`);
    }
    const layout = parseLayout(parsed.layout);
    const widget_order = Array.isArray(parsed.widget_order)
      ? parsed.widget_order.filter((w): w is string => typeof w === 'string')
      : [];
    const widgetIds = this.widgetIds(id);
    let surfaces: SpaceSurface[] = [];
    if (version >= 2 && Array.isArray(parsed.surfaces)) {
      for (const raw of parsed.surfaces) {
        const s = parseSurface(raw);
        if (s) surfaces.push(s);
      }
      surfaces = syncNativeSurfaces(surfaces, widget_order, widgetIds, layout);
    } else {
      surfaces = deriveLegacySurfaces(widget_order, widgetIds, layout);
    }
    const modeRaw = parsed.mode ?? parsed.layout_mode;
    const mode: SpaceLayoutMode = isMode(modeRaw) ? modeRaw : 'canvas';
    const focusedRaw = parsed.focused;
    const focused = typeof focusedRaw === 'string' && surfaces.some((s) => s.instance === focusedRaw) ? focusedRaw : null;
    const effectiveLayout = canvasLayoutFromSurfaces(surfaces);
    return {
      title: typeof parsed.title === 'string' ? parsed.title : id,
      icon: typeof parsed.icon === 'string' ? parsed.icon : DEFAULTS.icon,
      color: typeof parsed.color === 'string' ? parsed.color : DEFAULTS.color,
      instructions: typeof parsed.instructions === 'string' ? parsed.instructions : '',
      widget_order,
      layout: effectiveLayout,
      version: 2,
      mode,
      focused,
      surfaces,
    };
  }

  private writeFields(id: string, fields: SpaceFields): void {
    const dir = this.spaceDir(id);
    if (!dir) throw new Error(`invalid space id: ${id}`);
    fs.mkdirSync(path.join(dir, 'widgets'), { recursive: true });
    fields.layout = canvasLayoutFromSurfaces(fields.surfaces);
    fs.writeFileSync(path.join(dir, 'space.yaml'), serializeSpace(fields));
    noteChange(this.dataDir, `spaces/${id}/space.yaml`, 'spaces write');
  }

  private orderedWidgets(id: string, fields: SpaceFields): WidgetDescriptor[] {
    const dir = this.spaceDir(id);
    if (!dir) return [];
    const ids = this.widgetIds(id);
    const ordered = [...fields.widget_order.filter((w) => ids.includes(w)), ...ids.filter((w) => !fields.widget_order.includes(w)).sort()];
    return ordered.map((wid) => {
      const yamlFile = path.join(dir, 'widgets', `${wid}.yaml`);
      if (fs.existsSync(yamlFile)) {
        let meta: Record<string, unknown> = {};
        try { meta = parseYaml(fs.readFileSync(yamlFile, 'utf8')) as Record<string, unknown>; } catch { meta = { parseError: true }; }
        return { id: wid, kind: 'yaml' as const, meta };
      }
      return { id: wid, kind: 'code' as const, meta: {} };
    });
  }

  list(): SpaceSummary[] {
    const root = this.root();
    if (!fs.existsSync(root)) return [];
    const out: SpaceSummary[] = [];
    for (const entry of fs.readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory()) continue;
      let fields: SpaceFields | null = null;
      try { fields = this.readFields(entry.name); } catch { continue; /* future/corrupt records are never overwritten or listed as writable */ }
      if (!fields) continue;
      let updatedAt = 0;
      try { updatedAt = Math.round(fs.statSync(path.join(root, entry.name)).mtimeMs); } catch { /* the card shows no date */ }
      out.push({ id: entry.name, title: fields.title, icon: fields.icon, color: fields.color, widgetCount: this.widgetIds(entry.name).length, updatedAt });
    }
    return out;
  }

  read(id: string): SpaceFull | null {
    const fields = this.readFields(id);
    if (!fields) return null;
    return {
      id, title: fields.title, icon: fields.icon, color: fields.color,
      instructions: fields.instructions, order: fields.widget_order,
      widgets: this.orderedWidgets(id, fields), layout: fields.layout,
      version: 2, mode: fields.mode, focused: fields.focused, surfaces: fields.surfaces,
    };
  }

  /** Replace the Space's Canvas placements (widget positions/sizes, as
   *  tokens). Focus/Tiling placements and the focused surface are untouched
   *  so switching modes or focusing never corrupts the saved Canvas. */
  setLayout(id: string, layout: Record<string, WidgetLayout>): SpaceFull | null {
    const fields = this.readFields(id);
    if (!fields) return null;
    const ids = this.widgetIds(id);
    const clean: Record<string, WidgetLayout> = {};
    for (const [wid, value] of Object.entries(layout || {})) {
      if (!value) continue;
      const entry = parseCanvasPlacement(value);
      if (!hasPlacement(entry)) continue;
      // Widget ids without a surface yet become native surfaces; module
      // surfaces match by instance id. Unknown ids are dropped.
      if (!ids.includes(wid) && !fields.surfaces.some((s) => s.instance === wid)) continue;
      clean[wid] = entry;
    }
    const surfaces: SpaceSurface[] = fields.surfaces.map((s) => {
      if (Object.prototype.hasOwnProperty.call(clean, s.instance)) return withCanvas(s, clean[s.instance]);
      if (s.kind === 'space-native-widget') return withCanvas(s, {});
      return s;
    });
    const present = new Set(surfaces.map((s) => s.instance));
    for (const wid of ids) {
      if (!present.has(wid)) {
        const s: SpaceSurface = { instance: wid, owner: 'space', kind: 'space-native-widget' };
        if (clean[wid]) s.placement = { canvas: clean[wid] };
        surfaces.push(s);
      }
    }
    fields.surfaces = surfaces;
    this.writeFields(id, fields);
    return this.read(id);
  }

  create(id: string, title: string, opts: { icon?: string; color?: string; instructions?: string } = {}): SpaceFull {
    if (!this.spaceDir(id)) throw new Error(`invalid space id: ${id}`);
    if (this.readFields(id)) throw new Error(`space already exists: ${id}`);
    this.writeFields(id, {
      ...DEFAULTS, title: title || id, widget_order: [], layout: {}, surfaces: [],
      ...(opts.icon ? { icon: opts.icon } : {}),
      ...(opts.color ? { color: opts.color } : {}),
      ...(opts.instructions ? { instructions: opts.instructions } : {}),
    });
    return this.read(id) as SpaceFull;
  }

  rename(id: string, title: string): SpaceFull | null {
    const fields = this.readFields(id);
    if (!fields) return null;
    fields.title = title;
    this.writeFields(id, fields);
    return this.read(id);
  }

  setInstructions(id: string, instructions: string): SpaceFull | null {
    const fields = this.readFields(id);
    if (!fields) return null;
    fields.instructions = instructions;
    this.writeFields(id, fields);
    return this.read(id);
  }

  /** Icon/color metadata (Fidelity Step 5 — the space header's selector). */
  setMeta(id: string, meta: { icon?: string; color?: string }): SpaceFull | null {
    const fields = this.readFields(id);
    if (!fields) return null;
    if (typeof meta.icon === 'string' && meta.icon) fields.icon = meta.icon.slice(0, 60);
    if (typeof meta.color === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(meta.color)) fields.color = meta.color;
    this.writeFields(id, fields);
    return this.read(id);
  }

  remove(id: string): boolean {
    const dir = this.spaceDir(id);
    if (!dir || !fs.existsSync(dir)) return false;
    fs.rmSync(dir, { recursive: true, force: true });
    noteChange(this.dataDir, `spaces/${id}`, 'spaces delete');
    return true;
  }

  upsertWidget(id: string, wid: string, kind: 'yaml' | 'code', content: string): SpaceFull | null {
    const fields = this.readFields(id);
    const dir = this.spaceDir(id);
    if (!fields || !dir || !SPACE_ID_RE.test(wid)) return null;
    const ext = kind === 'yaml' ? 'yaml' : 'ts';
    const other = kind === 'yaml' ? 'ts' : 'yaml';
    fs.rmSync(path.join(dir, 'widgets', `${wid}.${other}`), { force: true });
    fs.writeFileSync(path.join(dir, 'widgets', `${wid}.${ext}`), content);
    if (!fields.widget_order.includes(wid)) fields.widget_order.push(wid);
    if (!fields.surfaces.some((s) => s.instance === wid)) {
      fields.surfaces.push({ instance: wid, owner: 'space', kind: 'space-native-widget' });
    }
    this.writeFields(id, fields);
    return this.read(id);
  }

  removeWidget(id: string, wid: string): SpaceFull | null {
    const fields = this.readFields(id);
    const dir = this.spaceDir(id);
    if (!fields || !dir) return null;
    fs.rmSync(path.join(dir, 'widgets', `${wid}.yaml`), { force: true });
    fs.rmSync(path.join(dir, 'widgets', `${wid}.ts`), { force: true });
    fields.widget_order = fields.widget_order.filter((w) => w !== wid);
    fields.surfaces = fields.surfaces.filter((s) => !(s.kind === 'space-native-widget' && s.instance === wid));
    if (fields.focused === wid) fields.focused = null;
    this.writeFields(id, fields);
    return this.read(id);
  }

  setOrder(id: string, order: string[]): SpaceFull | null {
    const fields = this.readFields(id);
    if (!fields) return null;
    const ids = this.widgetIds(id);
    fields.widget_order = order.filter((w) => ids.includes(w));
    this.writeFields(id, fields);
    return this.read(id);
  }

  /** Add or update one surface instance. Structural validation always runs;
   *  module ownership and singleton/multi rules run when the module catalog
   *  was supplied to the store. Canvas placements of other surfaces are
   *  never changed here. */
  upsertSurface(id: string, raw: unknown): SpaceFull | null {
    const fields = this.readFields(id);
    if (!fields) return null;
    const err = validateSpaceSurface(raw);
    if (err) throw new Error(err);
    const parsed = parseSurface(raw) as SpaceSurface;
    const others = fields.surfaces.filter((s) => s.instance !== parsed.instance);
    if (parsed.kind === 'space-native-widget' && !this.widgetIds(id).includes(parsed.instance)) {
      throw new Error(`space-native-widget "${parsed.instance}" has no widget file (create it with the widgets API first)`);
    }
    if (this.opts.modules) {
      const modErr = validateSurfaceForModules(parsed, fields.surfaces, this.opts.modules());
      if (modErr) throw new Error(modErr);
    }
    fields.surfaces = [...others, parsed];
    if (parsed.presentation?.minimized !== undefined && parsed.placement?.canvas) {
      if (parsed.presentation.minimized) parsed.placement.canvas.minimized = true;
      else delete parsed.placement.canvas.minimized;
    }
    if (fields.focused && !fields.surfaces.some((s) => s.instance === fields.focused)) fields.focused = null;
    this.writeFields(id, fields);
    return this.read(id);
  }

  /** Remove a surface instance from the Space. Native widget surfaces also
   *  delete their widget file, matching the close action. */
  removeSurface(id: string, instance: string): SpaceFull | null {
    const fields = this.readFields(id);
    const dir = this.spaceDir(id);
    if (!fields || !dir) return null;
    const surface = fields.surfaces.find((s) => s.instance === instance);
    if (!surface) return null;
    if (surface.kind === 'space-native-widget') {
      fs.rmSync(path.join(dir, 'widgets', `${instance}.yaml`), { force: true });
      fs.rmSync(path.join(dir, 'widgets', `${instance}.ts`), { force: true });
      fields.widget_order = fields.widget_order.filter((w) => w !== instance);
    }
    fields.surfaces = fields.surfaces.filter((s) => s.instance !== instance);
    if (fields.focused === instance) fields.focused = null;
    this.writeFields(id, fields);
    return this.read(id);
  }

  setMode(id: string, mode: unknown, focused?: unknown): SpaceFull | null {
    const fields = this.readFields(id);
    if (!fields) return null;
    if (!isMode(mode)) throw new Error('mode must be canvas|focus|tiling');
    fields.mode = mode;
    if (typeof focused === 'string' || focused === null) {
      if (focused === null) fields.focused = null;
      else if (fields.surfaces.some((s) => s.instance === focused)) fields.focused = focused;
      else throw new Error(`no surface with instance "${focused}"`);
    }
    this.writeFields(id, fields);
    return this.read(id);
  }

  setFocused(id: string, instance: unknown): SpaceFull | null {
    const fields = this.readFields(id);
    if (!fields) return null;
    if (instance === null) { fields.focused = null; this.writeFields(id, fields); return this.read(id); }
    if (typeof instance !== 'string' || !fields.surfaces.some((s) => s.instance === instance)) {
      throw new Error(`no surface with instance "${String(instance)}"`);
    }
    fields.focused = instance;
    this.writeFields(id, fields);
    return this.read(id);
  }

  setSurfacePresentation(id: string, instance: string, patch: unknown): SpaceFull | null {
    const fields = this.readFields(id);
    if (!fields) return null;
    if (!isPlainObject(patch)) throw new Error('presentation patch must be an object');
    const surface = fields.surfaces.find((s) => s.instance === instance);
    if (!surface) throw new Error(`no surface with instance "${instance}"`);
    const presentation: SpaceSurfacePresentation = { ...(surface.presentation ?? {}) };
    if (patch.title !== undefined) {
      if (typeof patch.title !== 'string') throw new Error('presentation.title must be a string');
      if (patch.title.trim()) presentation.title = patch.title.slice(0, 120); else delete presentation.title;
    }
    if (patch.minimized !== undefined) {
      if (typeof patch.minimized !== 'boolean') throw new Error('presentation.minimized must be true or false');
      if (patch.minimized) presentation.minimized = true; else delete presentation.minimized;
    }
    if (patch.config !== undefined) {
      if (!isPlainObject(patch.config)) throw new Error('config must be an object');
      if (JSON.stringify(patch.config).length > 16_000) throw new Error('config is too large (16 KB max)');
      surface.config = JSON.parse(JSON.stringify(patch.config)) as Record<string, unknown>;
    }
    if (Object.keys(presentation).length) surface.presentation = presentation; else delete surface.presentation;
    if (patch.minimized !== undefined && surface.kind === 'space-native-widget') {
      const canvas = canvasOf(surface);
      if (patch.minimized) canvas.minimized = true; else delete canvas.minimized;
      surface.placement = { ...(surface.placement ?? {}) };
      const nextCanvas = parseCanvasPlacement(canvas);
      if (hasPlacement(nextCanvas)) surface.placement.canvas = nextCanvas; else delete surface.placement.canvas;
      if (!Object.keys(surface.placement).length) delete surface.placement;
    }
    this.writeFields(id, fields);
    return this.read(id);
  }

  /** Absolute path of a code widget's source, or null. */
  widgetSourcePath(id: string, wid: string): string | null {
    const dir = this.spaceDir(id);
    if (!dir || !SPACE_ID_RE.test(wid)) return null;
    const file = path.join(dir, 'widgets', `${wid}.ts`);
    return fs.existsSync(file) ? file : null;
  }

  /** The space's agent instructions, or null when it carries none. */
  instructionsFor(id: string): string | null {
    try {
      const fields = this.readFields(id);
      const text = fields?.instructions.trim();
      return text ? text : null;
    } catch { return null; }
  }
}

/** Locate the editable starter home in L1, or the dev-tree copy for tests. */
function starterHomeDir(dataDir: string): string | null {
  const candidates = [path.join(dataDir, 'system', 'starter', 'spaces', 'home')];
  let up = __dirname;
  for (let i = 0; i < 6; i++) {
    candidates.push(path.join(up, 'starter', 'spaces', 'home'));
    up = path.dirname(up);
  }
  return candidates.find((p) => fs.existsSync(path.join(p, 'widgets'))) ?? null;
}

/**
 * Seed the starter space when the layer has none. Source assets live in
 * the editable product starter; existing private spaces are never changed.
 */
export function ensureStarterSpace(dataDir: string): void {
  const store = new SpacesStore(dataDir);
  if (store.list().length > 0) return;
  const src = starterHomeDir(dataDir);
  if (!src) return;
  store.create('home', 'Home');
  const widgetsDir = path.join(src, 'widgets');
  for (const entry of fs.readdirSync(widgetsDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const ext = path.extname(entry.name);
    if (ext !== '.yaml' && ext !== '.ts') continue;
    const id = path.basename(entry.name, ext);
    const content = fs.readFileSync(path.join(widgetsDir, entry.name), 'utf8');
    store.upsertWidget('home', id, ext === '.yaml' ? 'yaml' : 'code', content);
  }
  const layoutFile = path.join(src, 'layout.json');
  if (fs.existsSync(layoutFile)) {
    const layout = JSON.parse(fs.readFileSync(layoutFile, 'utf8')) as Record<string, { position?: string; size?: string }>;
    store.setLayout('home', layout as never);
  }
}

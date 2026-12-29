import fs from 'node:fs';
import path from 'node:path';
import { parseYaml } from './yaml';
import { noteChange } from './versioning';

// Spaces (Phase 3 Step 1): a space is a FOLDER in the writable layer —
// spaces/<id>/space.yaml + spaces/<id>/widgets/<wid>.yaml|.ts — identity
// is the path, exactly as v1 had it. The backend keeps the index and the
// write discipline; the spaces module (Step 2) renders. Space.yaml
// carries title, icon, color, agent instructions, and widget order.
// Writes version through the same auto-commit path as agent file writes.

export const SPACE_ID_RE = /^[a-z0-9][a-z0-9-_]*$/;

export interface SpaceSummary { id: string; title: string; icon: string; color: string; widgetCount: number; updatedAt: number }
export interface WidgetDescriptor { id: string; kind: 'yaml' | 'code'; meta: Record<string, unknown> }
export interface SpaceFull {
  id: string; title: string; icon: string; color: string; instructions: string;
  order: string[]; widgets: WidgetDescriptor[]; layout: Record<string, WidgetLayout>;
}

function parseLayout(raw: unknown): Record<string, WidgetLayout> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, WidgetLayout> = {};
  for (const [wid, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== 'object') continue;
    const v = value as Record<string, unknown>;
    const entry: WidgetLayout = {};
    if (typeof v.position === 'string') entry.position = v.position;
    if (typeof v.size === 'string') entry.size = v.size;
    if (v.minimized === true) entry.minimized = true;
    if (entry.position || entry.size || entry.minimized) out[wid] = entry;
  }
  return out;
}

export interface WidgetLayout { position?: string; size?: string; minimized?: boolean }

interface SpaceFields { title: string; icon: string; color: string; instructions: string; widget_order: string[]; layout: Record<string, WidgetLayout> }

const DEFAULTS: SpaceFields = { title: '', icon: 'space_dashboard', color: '#94bcff', instructions: '', widget_order: [], layout: {} };

function serializeSpace(f: SpaceFields): string {
  const lines = [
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
  }
  return lines.join('\n') + '\n';
}

export class SpacesStore {
  constructor(private dataDir: string) {}

  private root(): string { return path.join(this.dataDir, 'spaces'); }

  private spaceDir(id: string): string | null {
    if (!SPACE_ID_RE.test(id)) return null;
    return path.join(this.root(), id);
  }

  private readFields(id: string): SpaceFields | null {
    const dir = this.spaceDir(id);
    if (!dir) return null;
    const file = path.join(dir, 'space.yaml');
    if (!fs.existsSync(file)) return null;
    const parsed = parseYaml(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    return {
      title: typeof parsed.title === 'string' ? parsed.title : id,
      icon: typeof parsed.icon === 'string' ? parsed.icon : DEFAULTS.icon,
      color: typeof parsed.color === 'string' ? parsed.color : DEFAULTS.color,
      instructions: typeof parsed.instructions === 'string' ? parsed.instructions : '',
      widget_order: Array.isArray(parsed.widget_order) ? parsed.widget_order.filter((w): w is string => typeof w === 'string') : [],
      layout: parseLayout(parsed.layout),
    };
  }

  private writeFields(id: string, fields: SpaceFields): void {
    const dir = this.spaceDir(id);
    if (!dir) throw new Error(`invalid space id: ${id}`);
    fs.mkdirSync(path.join(dir, 'widgets'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'space.yaml'), serializeSpace(fields));
    noteChange(this.dataDir, `spaces/${id}/space.yaml`, 'spaces write');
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
      const fields = this.readFields(entry.name);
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
    };
  }

  /** Replace the space's layout map (widget positions/sizes, as tokens). */
  setLayout(id: string, layout: Record<string, WidgetLayout>): SpaceFull | null {
    const fields = this.readFields(id);
    if (!fields) return null;
    const ids = this.widgetIds(id);
    const clean: Record<string, WidgetLayout> = {};
    for (const [wid, value] of Object.entries(layout || {})) {
      if (!ids.includes(wid) || !value) continue;
      const entry: WidgetLayout = {};
      if (typeof value.position === 'string') entry.position = value.position;
      if (typeof value.size === 'string') entry.size = value.size;
      if (value.minimized === true) entry.minimized = true;
      if (entry.position || entry.size || entry.minimized) clean[wid] = entry;
    }
    fields.layout = clean;
    this.writeFields(id, fields);
    return this.read(id);
  }

  create(id: string, title: string, opts: { icon?: string; color?: string; instructions?: string } = {}): SpaceFull {
    if (!this.spaceDir(id)) throw new Error(`invalid space id: ${id}`);
    if (this.readFields(id)) throw new Error(`space already exists: ${id}`);
    this.writeFields(id, {
      ...DEFAULTS, title: title || id,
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
    delete fields.layout[wid];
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

  /** Absolute path of a code widget's source, or null. */
  widgetSourcePath(id: string, wid: string): string | null {
    const dir = this.spaceDir(id);
    if (!dir || !SPACE_ID_RE.test(wid)) return null;
    const file = path.join(dir, 'widgets', `${wid}.ts`);
    return fs.existsSync(file) ? file : null;
  }

  /** The space's agent instructions, or null when it carries none. */
  instructionsFor(id: string): string | null {
    const fields = this.readFields(id);
    const text = fields?.instructions.trim();
    return text ? text : null;
  }
}

/**
 * Seed the starter space when the layer has none, so the canvas is never
 * empty on a fresh habitat (Phase 3 Step 2). Idempotent; called from
 * main() only, never from createServer (tests build their own worlds).
 */
const STARTER_CLOCK = `import { defineWidget } from 'ca:host';

// The clock widget: plain DOM, a one-second tick, cleanup on unmount.
export default defineWidget({
  title: 'Clock',
  mount(el, ctx) {
    const line = document.createElement('div');
    line.style.cssText = 'font-size:28px;font-weight:600;color:var(--color-ice)';
    const sub = document.createElement('div');
    sub.style.cssText = 'color:var(--color-text-secondary);font-size:12px';
    el.append(line, sub);
    const tick = () => {
      const now = new Date();
      line.textContent = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      sub.textContent = now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  },
});
`;

const STARTER_TRAIL = `import { defineWidget } from 'ca:host';

// The trail widget: live data through the brokered API — the engine's
// recent record, refreshed every 15 seconds.
export default defineWidget({
  title: 'Recent turns',
  mount(el, ctx) {
    const line = document.createElement('div');
    line.style.cssText = 'color:var(--color-text-secondary);font-size:13px';
    line.textContent = 'Loading the trail…';
    el.append(line);
    let live = true;
    const load = async () => {
      try {
        const res = await ctx.host.api.get('/api/trail?limit=5') as { records?: { outcome: string | null; model: string }[] };
        if (!live) return;
        const records = res.records ?? [];
        line.textContent = records.length
          ? records.map((r) => r.outcome ?? 'in flight').join(' · ')
          : 'No turns yet — say hello to the agent.';
      } catch {
        if (line) line.textContent = 'Trail unavailable.';
      }
    };
    void load();
    const timer = setInterval(load, 15000);
    return () => { live = false; clearInterval(timer); };
  },
});
`;

export function ensureStarterSpace(dataDir: string): void {
  const store = new SpacesStore(dataDir);
  if (store.list().length > 0) return;
  store.create('home', 'Home');
  store.upsertWidget('home', 'welcome', 'yaml',
    'title: "Welcome"\nbody: "This is your first space — a canvas of widgets. Drag widgets by their headers, resize them from the size menu, and add your own from the toolbar. Spaces are folders in the writable layer; everything here is a file."\n');
  store.upsertWidget('home', 'clock', 'code', STARTER_CLOCK);
  store.upsertWidget('home', 'trail', 'code', STARTER_TRAIL);
  store.setLayout('home', {
    welcome: { position: '0,0', size: '8x3' },
    clock: { position: '8,0', size: '4x3' },
    trail: { position: '0,3', size: '12x2' },
  });
}

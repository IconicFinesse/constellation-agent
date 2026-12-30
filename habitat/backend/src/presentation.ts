// Constellation OS Item 6 — non-destructive Presentation & Integration
// editing for private L2 modules, extended by the OS polish pass with
// capability reporting and four non-destructive add actions.
//
// Flag edits only change presentation booleans in module.yaml: shell.app,
// shell.launcher, and the visible/enabled flags of already-declared shell
// commands. The add actions create missing files only when none exist and
// append declarations for private modules: a Settings pane, a Desktop
// widget, a route command + active-app menu (view required), or a
// background server half with one starter storage tool. Existing files,
// declarations, and private module data are never overwritten. Shipped
// `_core` modules are product source and go through the gated system_edit
// path instead.
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { parseYaml } from './yaml';
import { validateManifest, type ModuleHost, type ModuleInfo, type ModuleManifest } from './modules';
import { noteChange, flushVersioning } from './versioning';

export class PresentationError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
    this.name = 'PresentationError';
  }
}

export interface PresentationCommand {
  id: string;
  title: string;
  visible: boolean;
  enabled: boolean;
}

export const PRESENTATION_ADD_ACTIONS = ['settings-pane', 'widget', 'command', 'background'] as const;
export type PresentationAddAction = (typeof PRESENTATION_ADD_ACTIONS)[number];

export interface PresentationCapabilities {
  app: boolean;
  launcher: boolean;
  settings: boolean;
  widgets: boolean;
  commands: boolean;
  context: boolean;
  service: boolean;
  settingsPanes: string[];
  widgetsDeclared: string[];
  commandsDeclared: string[];
  contextProviders: string[];
  tools: string[];
  hasView: boolean;
  hasServer: boolean;
}

export interface PresentationAddState {
  available: boolean;
  reason: string | null;
}

export type PresentationAddMap = Record<PresentationAddAction, PresentationAddState>;

export interface PresentationView {
  id: string;
  title: string;
  app: boolean;
  launcher: boolean;
  editable: true;
  commands: PresentationCommand[];
  note?: string;
  capabilities: PresentationCapabilities;
  addable: PresentationAddMap;
  addableActions: PresentationAddAction[];
}

export interface PresentationUpdateResult {
  presentation: PresentationView;
  module: ModuleInfo | null;
}

const AUTHOR_RE = /^[A-Za-z0-9_-]+$/;
const NAME_RE = /^[A-Za-z0-9_-]+$/;

let hostRef: ModuleHost | null = null;

/** Server startup installs its ModuleHost here so presentation edits rescan
 *  and return the live index entry. */
export function setPresentationHost(host: ModuleHost | null): void { hostRef = host; }
export function getPresentationHost(): ModuleHost | null { return hostRef; }

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateModuleId(author: string, name: string): void {
  if (typeof author !== 'string' || !AUTHOR_RE.test(author)) {
    throw new PresentationError(400, `invalid module author "${String(author)}" (safe author identifier required)`);
  }
  if (typeof name !== 'string' || !NAME_RE.test(name)) {
    throw new PresentationError(400, `invalid module name "${String(name)}" (safe module identifier required)`);
  }
  if (author === '_core') {
    throw new PresentationError(403, `${author}/${name} is a shipped module; shipped module presentation uses gated system_edit (Admin > System)`);
  }
}

function privateModuleDir(dataDir: string, author: string, name: string): string {
  validateModuleId(author, name);
  const root = path.resolve(dataDir, 'modules');
  const dir = path.resolve(root, author, name);
  if (dir !== root && !dir.startsWith(root + path.sep)) {
    throw new PresentationError(400, 'module path escapes the private layer');
  }
  if (!fs.existsSync(dir)) {
    throw new PresentationError(404, `module not found in the private layer: ${author}/${name}`);
  }
  let realRoot: string;
  let realDir: string;
  try {
    realRoot = fs.realpathSync(root);
    realDir = fs.realpathSync(dir);
  } catch {
    throw new PresentationError(404, `module not found in the private layer: ${author}/${name}`);
  }
  if (realDir !== realRoot && !realDir.startsWith(realRoot + path.sep)) {
    throw new PresentationError(400, 'module path escapes the private layer');
  }
  if (!fs.statSync(realDir).isDirectory()) {
    throw new PresentationError(404, `module not found in the private layer: ${author}/${name}`);
  }
  return realDir;
}

interface LoadedPrivateManifest {
  dir: string;
  manifestFile: string;
  stat: fs.Stats;
  text: string;
  raw: Record<string, unknown>;
  manifest: ModuleManifest;
}

function loadPrivateManifest(dataDir: string, author: string, name: string): LoadedPrivateManifest {
  const dir = privateModuleDir(dataDir, author, name);
  const manifestFile = path.join(dir, 'module.yaml');
  let stat: fs.Stats;
  try {
    stat = fs.statSync(manifestFile);
  } catch {
    throw new PresentationError(404, `module manifest not found: ${author}/${name}/module.yaml`);
  }
  if (!stat.isFile()) throw new PresentationError(404, `module manifest not found: ${author}/${name}/module.yaml`);
  let text: string;
  try {
    text = fs.readFileSync(manifestFile, 'utf8');
  } catch (err) {
    throw new PresentationError(400, `cannot read module manifest: ${err instanceof Error ? err.message : 'unknown error'}`);
  }
  let raw: Record<string, unknown>;
  try {
    raw = parseYaml(text);
  } catch (err) {
    throw new PresentationError(400, `module manifest does not parse: ${err instanceof Error ? err.message : 'invalid yaml'}`);
  }
  let manifest: ModuleManifest;
  try {
    manifest = validateManifest(raw, name);
  } catch (err) {
    throw new PresentationError(400, `module manifest is invalid: ${err instanceof Error ? err.message : 'invalid manifest'}`);
  }
  return { dir, manifestFile, stat, text, raw, manifest };
}

function safeModulePath(dir: string, rel: string): string | null {
  const full = path.resolve(dir, rel);
  if (full !== dir && !full.startsWith(dir + path.sep)) return null;
  return full;
}

function moduleFileExists(dir: string, rel: string): boolean {
  const full = safeModulePath(dir, rel);
  if (!full) return false;
  try {
    return fs.existsSync(full) && fs.statSync(full).isFile();
  } catch {
    return false;
  }
}

function manifestHasView(dir: string, manifest: ModuleManifest): boolean {
  if (!manifest.view || !manifest.view.trim()) return false;
  return moduleFileExists(dir, manifest.view);
}

function slugFromName(name: string): string {
  const cleaned = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const base = cleaned || 'module';
  return /^[a-z]/.test(base) ? base : `m-${base}`;
}

function toolNameFromModule(name: string, existing: Set<string>): string {
  const cleaned = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'module';
  const base = /^[a-z]/.test(cleaned) ? cleaned : `m_${cleaned}`;
  let candidate = `${base}_ping`;
  let n = 2;
  while (existing.has(candidate)) {
    candidate = `${base}_ping_${n}`;
    n += 1;
  }
  return candidate;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function computeAddability(
  author: string,
  name: string,
  manifest: ModuleManifest,
  raw: Record<string, unknown>,
  dir: string,
): { states: PresentationAddMap; hasView: boolean } {
  void author;
  void name;
  const hasView = manifestHasView(dir, manifest);
  const settingsReason = manifest.shell.settings.length > 0
    ? 'a Settings pane is already declared'
    : moduleFileExists(dir, 'settings-pane.html')
      ? 'settings-pane.html already exists'
      : moduleFileExists(dir, 'settings-pane.ts')
        ? 'settings-pane.ts already exists'
        : null;
  const widgetReason = manifest.widgets.length > 0
    ? 'a widget is already declared'
    : raw.tiles !== undefined && raw.tiles !== null
      ? 'a legacy tiles declaration exists'
      : moduleFileExists(dir, 'ext/widgets/card.html')
        ? 'ext/widgets/card.html already exists'
        : moduleFileExists(dir, 'panel.ts')
          ? 'panel.ts already exists'
          : null;
  let commandReason: string | null = null;
  if (!manifest.view || !manifest.view.trim()) commandReason = 'module has no view to open';
  else if (!hasView) commandReason = `view file "${manifest.view}" was not found`;
  else if (manifest.shell.commands.some((cmd) => cmd.id === 'open')) commandReason = 'command "open" is already declared';
  else if (manifest.shell.menus.some((menu) => menu.id === 'app')) commandReason = 'menu "app" is already declared';
  const serverDeclared = !!manifest.server || (typeof raw.server === 'string' && raw.server.trim().length > 0);
  const backgroundReason = serverDeclared
    ? `server half already declared${manifest.server ? ` (${manifest.server})` : ''}`
    : moduleFileExists(dir, 'server.ts')
      ? 'server.ts already exists'
      : null;
  const state = (reason: string | null): PresentationAddState => ({ available: reason === null, reason });
  const states: PresentationAddMap = {
    'settings-pane': state(settingsReason),
    'widget': state(widgetReason),
    'command': state(commandReason),
    'background': state(backgroundReason),
  };
  return { states, hasView };
}

function viewFromManifest(
  author: string,
  name: string,
  manifest: ModuleManifest,
  raw: Record<string, unknown>,
  dir: string,
): PresentationView {
  const { states, hasView } = computeAddability(author, name, manifest, raw, dir);
  const view: PresentationView = {
    id: `${author}/${name}`,
    title: manifest.title,
    app: manifest.shell.application,
    launcher: manifest.shell.launcher,
    editable: true,
    commands: manifest.shell.commands.map((cmd) => ({
      id: cmd.id,
      title: cmd.title,
      visible: cmd.visible,
      enabled: cmd.enabled,
    })),
    capabilities: {
      app: manifest.shell.application,
      launcher: manifest.shell.launcher,
      settings: manifest.shell.settings.length > 0,
      widgets: manifest.widgets.length > 0,
      commands: manifest.shell.commands.length > 0,
      context: manifest.shell.context.length > 0,
      service: !!manifest.server || manifest.tools.length > 0,
      settingsPanes: manifest.shell.settings.map((pane) => pane.id),
      widgetsDeclared: manifest.widgets.map((widget) => widget.id),
      commandsDeclared: manifest.shell.commands.map((cmd) => cmd.id),
      contextProviders: manifest.shell.context.map((entry) => entry.id),
      tools: manifest.tools.map((tool) => tool.name),
      hasView,
      hasServer: !!manifest.server,
    },
    addable: states,
    addableActions: PRESENTATION_ADD_ACTIONS.filter((action) => states[action].available),
  };
  if (!manifest.shellExplicit) {
    view.note = 'No explicit shell block: presentation is derived from the routed view. Saving writes shell.version: 1 and the selected flags.';
  }
  return view;
}

export function readPresentation(dataDir: string, author: string, name: string): PresentationView {
  const loaded = loadPrivateManifest(dataDir, author, name);
  return viewFromManifest(author, name, loaded.manifest, loaded.raw, loaded.dir);
}

interface CommandEdit { id: string; visible?: boolean; enabled?: boolean }

interface EditPatch {
  kind: 'edit';
  app?: boolean;
  launcher?: boolean;
  commands: CommandEdit[];
}

interface AddPatch {
  kind: 'add';
  action: PresentationAddAction;
}

type NormalizedPatch = EditPatch | AddPatch;

function normalizePatch(patch: unknown): NormalizedPatch {
  if (!isPlainObject(patch)) throw new PresentationError(400, 'presentation patch must be a JSON object');
  if (patch.add !== undefined) {
    const keys = Object.keys(patch);
    if (keys.length > 1) {
      const others = keys.filter((key) => key !== 'add').join(', ');
      throw new PresentationError(400, `add cannot be combined with other presentation fields (${others}); send { add } alone`);
    }
    if (typeof patch.add !== 'string') {
      throw new PresentationError(400, `add must be one of: ${PRESENTATION_ADD_ACTIONS.join(', ')}`);
    }
    if (!(PRESENTATION_ADD_ACTIONS as readonly string[]).includes(patch.add)) {
      throw new PresentationError(400, `unknown add action "${patch.add}" (allowed: ${PRESENTATION_ADD_ACTIONS.join(', ')})`);
    }
    return { kind: 'add', action: patch.add as PresentationAddAction };
  }
  const allowedTop = new Set(['app', 'launcher', 'commands']);
  for (const key of Object.keys(patch)) {
    if (!allowedTop.has(key)) throw new PresentationError(400, `unknown presentation field "${key}" (allowed: app, launcher, commands)`);
  }
  const out: EditPatch = { kind: 'edit', commands: [] };
  if (patch.app !== undefined) {
    if (typeof patch.app !== 'boolean') throw new PresentationError(400, 'app must be true or false');
    out.app = patch.app;
  }
  if (patch.launcher !== undefined) {
    if (typeof patch.launcher !== 'boolean') throw new PresentationError(400, 'launcher must be true or false');
    out.launcher = patch.launcher;
  }
  if (patch.commands !== undefined) {
    if (!isPlainObject(patch.commands)) throw new PresentationError(400, 'commands must be an object keyed by declared command id');
    for (const id of Object.keys(patch.commands)) {
      if (!id) throw new PresentationError(400, 'command id must be a non-empty string');
      const entry = patch.commands[id];
      if (!isPlainObject(entry)) throw new PresentationError(400, `commands.${id} must be an object with visible and/or enabled`);
      for (const key of Object.keys(entry)) {
        if (key !== 'visible' && key !== 'enabled') {
          throw new PresentationError(400, `commands.${id}: unknown field "${key}" (allowed: visible, enabled)`);
        }
      }
      const edit: CommandEdit = { id };
      if (entry.visible !== undefined) {
        if (typeof entry.visible !== 'boolean') throw new PresentationError(400, `commands.${id}.visible must be true or false`);
        edit.visible = entry.visible;
      }
      if (entry.enabled !== undefined) {
        if (typeof entry.enabled !== 'boolean') throw new PresentationError(400, `commands.${id}.enabled must be true or false`);
        edit.enabled = entry.enabled;
      }
      if (edit.visible === undefined && edit.enabled === undefined) {
        throw new PresentationError(400, `commands.${id} must set visible and/or enabled`);
      }
      out.commands.push(edit);
    }
  }
  if (out.app === undefined && out.launcher === undefined && out.commands.length === 0) {
    throw new PresentationError(400, 'presentation patch has no fields to update (use app, launcher, commands, or add)');
  }
  return out;
}

async function rescanModule(author: string, name: string): Promise<ModuleInfo | null> {
  let module: ModuleInfo | null = null;
  if (hostRef) {
    try {
      await hostRef.scan();
    } catch (err) {
      console.error('presentation rescan failed:', err);
    }
    module = hostRef.listModules().find((m) => m.author === author && m.name === name) ?? null;
  }
  return module;
}

interface NewCapabilityFile {
  rel: string;
  content: string;
}

// Generated files start from the validated settings/widget/application
// presets under habitat/authoring/development/presets and are parameterized
// with this module's title and identifiers. They are embedded here so the
// runtime does not depend on the product authoring tree being present.
function settingsPaneHtml(title: string, slug: string): string {
  const t = escapeHtml(title);
  return `<div class="${slug}-settings">
  <p class="${slug}-settings-intro">This pane is declared in ${t}’s <code>module.yaml</code>. Settings mounted it; the field below saves the shared note through <code>host.storage</code> under this module’s own KV namespace.</p>
  <label class="${slug}-field" for="${slug}-settings-note">
    <span>Shared note</span>
    <input id="${slug}-settings-note" class="${slug}-input" type="text" maxlength="240" autocomplete="off" placeholder="Type a note and save it" disabled>
  </label>
  <div class="${slug}-actions">
    <button type="button" id="${slug}-settings-save" class="secondary-button" disabled>Save note</button>
    <span id="${slug}-settings-status" class="muted" role="status"></span>
  </div>
</div>
`;
}

function settingsPaneTs(slug: string, noteKey: string): string {
  const keyLiteral = JSON.stringify(noteKey);
  return `import type { ModuleHostApi, ModuleStore } from 'ca:host';

const NOTE_KEY = ${keyLiteral};

export function createStore(host: ModuleHostApi): ModuleStore {
  let disposed = false;
  let saved = '';

  return {
    async mount(el: HTMLElement): Promise<void> {
      const input = el.querySelector<HTMLInputElement>('#${slug}-settings-note');
      const save = el.querySelector<HTMLButtonElement>('#${slug}-settings-save');
      const status = el.querySelector<HTMLElement>('#${slug}-settings-status');
      if (!input || !save || !status) return;

      const sync = (): void => { save.disabled = input.value === saved; };
      const show = (value: string): void => {
        saved = value;
        input.value = value;
        input.disabled = false;
        sync();
      };

      input.addEventListener('input', sync);
      save.addEventListener('click', () => {
        save.disabled = true;
        status.textContent = 'Saving…';
        void host.storage.set(NOTE_KEY, input.value)
          .then(() => {
            if (disposed) return;
            saved = input.value;
            status.textContent = 'Saved. This note is stored in the module KV namespace.';
            sync();
          })
          .catch((err) => {
            if (disposed) return;
            status.textContent = \`Save failed: \${err instanceof Error ? err.message : 'unknown error'}\`;
            sync();
          });
      });

      try {
        const note = await host.storage.get<string>(NOTE_KEY);
        if (disposed) return;
        show(typeof note === 'string' ? note : '');
        status.textContent = 'Ready.';
      } catch (err) {
        if (disposed) return;
        input.disabled = false;
        status.textContent = \`Could not load the saved note: \${err instanceof Error ? err.message : 'unknown error'}\`;
      }
    },
    unmount(): void { disposed = true; },
  };
}
`;
}

function widgetCardHtml(title: string, defaultNote: string): string {
  return `<div class="card dash-panel" data-order="20" data-panel-store="panel.ts">
  <h3><x-icon>widgets</x-icon> <span class="mm-panel-title">${escapeHtml(title)}</span></h3>
  <p class="mm-panel-note">${escapeHtml(defaultNote)}</p>
  <p class="muted mm-panel-line">Reading the module index…</p>
</div>
`;
}

function widgetPanelTs(title: string, defaultNote: string): string {
  const titleLiteral = JSON.stringify(title);
  const noteLiteral = JSON.stringify(defaultNote);
  return `import type { ModuleHostApi, ModuleStore } from 'ca:host';

// Desktop widget panel store: per-instance label and note come from
// host.widget.config, so two placements differ independently.
export function createStore(host: ModuleHostApi): ModuleStore {
  return {
    async mount(el) {
      const cfg = host.widget?.config ?? {};
      const title = el.querySelector('.mm-panel-title');
      const note = el.querySelector('.mm-panel-note');
      if (title) title.textContent = typeof cfg.label === 'string' && cfg.label.trim() ? cfg.label : ${titleLiteral};
      if (note) note.textContent = typeof cfg.note === 'string' && cfg.note.trim() ? cfg.note : ${noteLiteral};
      const line = el.querySelector('.mm-panel-line');
      try {
        const modules = await host.api.modules();
        const loaded = modules.filter((m) => m.status === 'loaded').length;
        if (line) line.textContent = \`\${modules.length} modules discovered · \${loaded} loaded · instance \${host.widget?.instanceId ?? 'unknown'}.\`;
      } catch {
        if (line) line.textContent = 'Module index unreachable from here.';
      }
    },
  };
}
`;
}

function backgroundServerTs(toolName: string): string {
  const toolLiteral = JSON.stringify(toolName);
  return `import type { ModuleBroker } from 'ca:broker';

export function register(broker: ModuleBroker): void {
  broker.tools.handle(${toolLiteral}, async (_args, ctx) => {
    const n = Number((await ctx.storage.read('pings')) ?? '0') + 1;
    await ctx.storage.write('pings', String(n));
    ctx.log(${toolLiteral} + ' #' + n);
    return \`pong (\${n}) — ${toolName} background service is live\`;
  });
}
`;
}

function addLabel(action: PresentationAddAction): string {
  if (action === 'settings-pane') return 'Settings pane';
  if (action === 'widget') return 'widget';
  if (action === 'command') return 'menu & command';
  return 'background service';
}

async function addCapability(
  dataDir: string,
  author: string,
  name: string,
  loaded: LoadedPrivateManifest,
  action: PresentationAddAction,
): Promise<PresentationUpdateResult> {
  const { dir, manifest, raw, manifestFile, stat } = loaded;
  const { states, hasView } = computeAddability(author, name, manifest, raw, dir);
  if (action === 'command') {
    if (!manifest.view || !manifest.view.trim()) {
      throw new PresentationError(400, `cannot add menu & command: ${author}/${name} has no view`);
    }
    if (!hasView) {
      throw new PresentationError(400, `cannot add menu & command: view file "${manifest.view}" was not found`);
    }
    if (!states.command.available) {
      throw new PresentationError(409, `cannot add menu & command: ${states.command.reason}`);
    }
  } else if (!states[action].available) {
    throw new PresentationError(409, `cannot add ${addLabel(action)}: ${states[action].reason}`);
  }

  const nextRaw = JSON.parse(JSON.stringify(raw)) as Record<string, unknown>;
  const files: NewCapabilityFile[] = [];
  const title = manifest.title || name;
  const slug = slugFromName(name);
  const ensureShell = (): Record<string, unknown> => {
    if (!isPlainObject(nextRaw.shell)) nextRaw.shell = { version: 1 };
    const shell = nextRaw.shell as Record<string, unknown>;
    if (shell.version === undefined) shell.version = 1;
    return shell;
  };

  if (action === 'settings-pane') {
    const noteKey = `${slug}-settings-note`;
    files.push({ rel: 'settings-pane.html', content: settingsPaneHtml(title, slug) });
    files.push({ rel: 'settings-pane.ts', content: settingsPaneTs(slug, noteKey) });
    const shell = ensureShell();
    const paneId = slug;
    const entries = Array.isArray(shell.settings) ? (shell.settings as unknown[]) : [];
    entries.push({
      id: paneId,
      title: `${title} settings`,
      description: `Save a shared note for ${title}`,
      icon: 'tune',
      category: 'Modules',
      order: 50,
      keywords: [paneId, 'settings'],
      view: 'settings-pane.html',
      store: 'settings-pane.ts',
    });
    shell.settings = entries;
  } else if (action === 'widget') {
    const defaultNote = `A quick note from ${title}.`;
    files.push({ rel: 'ext/widgets/card.html', content: widgetCardHtml(title, defaultNote) });
    files.push({ rel: 'panel.ts', content: widgetPanelTs(title, defaultNote) });
    const entries = Array.isArray(nextRaw.widgets) ? (nextRaw.widgets as unknown[]) : [];
    entries.push({
      id: 'card',
      title,
      description: `A configurable widget offered by ${title}.`,
      icon: manifest.icon || '◆',
      spans: [1, 2],
      multiple: true,
      config: [
        {
          key: 'label',
          label: 'Label',
          type: 'text',
          default: title,
          placeholder: 'Widget heading',
          description: 'Shown as the widget heading.',
        },
        {
          key: 'note',
          label: 'Note',
          type: 'textarea',
          default: defaultNote,
          placeholder: 'Your note',
          description: 'Shown beneath the heading.',
        },
      ],
    });
    nextRaw.widgets = entries;
  } else if (action === 'command') {
    const shell = ensureShell();
    const commands = Array.isArray(shell.commands) ? (shell.commands as unknown[]) : [];
    commands.push({
      id: 'open',
      title: `Open ${title}`,
      description: `Open the ${title} app`,
      icon: 'open_in_new',
      category: title,
      order: 10,
      keywords: [slug],
      action: { kind: 'route', route: `#/m/${author}/${name}` },
    });
    shell.commands = commands;
    const menus = Array.isArray(shell.menus) ? (shell.menus as unknown[]) : [];
    menus.push({ id: 'app', title, order: 10, commands: ['open'] });
    shell.menus = menus;
  } else {
    const toolName = toolNameFromModule(name, new Set(manifest.tools.map((tool) => tool.name)));
    files.push({ rel: 'server.ts', content: backgroundServerTs(toolName) });
    nextRaw.server = 'server.ts';
    const tools = Array.isArray(nextRaw.tools) ? (nextRaw.tools as unknown[]) : [];
    tools.push({
      name: toolName,
      description: `Answer with a stored counter for ${title}`,
      reach: 'storage',
      gate: 'safe',
      parameters: { type: 'object', properties: {} },
    });
    nextRaw.tools = tools;
  }

  // Validate the complete candidate manifest before touching the filesystem.
  let nextText: string;
  try {
    nextText = serializeYaml(nextRaw);
  } catch (err) {
    throw new PresentationError(400, `cannot serialize candidate manifest: ${err instanceof Error ? err.message : 'serializer failed'}`);
  }
  let candidateRaw: Record<string, unknown>;
  try {
    candidateRaw = parseYaml(nextText);
  } catch (err) {
    throw new PresentationError(400, `serialized manifest does not parse: ${err instanceof Error ? err.message : 'invalid yaml'}`);
  }
  let candidateManifest: ModuleManifest;
  try {
    candidateManifest = validateManifest(candidateRaw, name);
  } catch (err) {
    throw new PresentationError(400, `candidate manifest is invalid: ${err instanceof Error ? err.message : 'invalid manifest'}`);
  }

  // Re-check targets right before writing; never overwrite an existing file.
  for (const file of files) {
    const full = safeModulePath(dir, file.rel);
    if (!full) throw new PresentationError(400, `unsafe generated file path: ${file.rel}`);
    if (fs.existsSync(full)) throw new PresentationError(409, `cannot add ${addLabel(action)}: ${file.rel} already exists`);
  }

  const createdFiles: string[] = [];
  const createdDirs: string[] = [];
  try {
    for (const file of files) {
      const full = safeModulePath(dir, file.rel)!;
      const missingDirs: string[] = [];
      let cursor = path.dirname(full);
      while (cursor !== dir && cursor.startsWith(dir + path.sep) && !fs.existsSync(cursor)) {
        missingDirs.push(cursor);
        cursor = path.dirname(cursor);
      }
      fs.mkdirSync(path.dirname(full), { recursive: true });
      createdDirs.unshift(...missingDirs);
      try {
        fs.writeFileSync(full, file.content, { encoding: 'utf8', mode: 0o644, flag: 'wx' });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
          throw new PresentationError(409, `cannot add ${addLabel(action)}: ${file.rel} already exists`);
        }
        throw err;
      }
      createdFiles.push(full);
    }
    const tmp = path.join(dir, `.module.yaml.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
    try {
      fs.writeFileSync(tmp, nextText, { encoding: 'utf8', mode: stat.mode & 0o777 });
      fs.renameSync(tmp, manifestFile);
    } catch (err) {
      try { fs.unlinkSync(tmp); } catch { /* temp already gone */ }
      throw err;
    }
  } catch (err) {
    for (const full of createdFiles) {
      try { fs.unlinkSync(full); } catch { /* already gone */ }
    }
    for (const createdDir of createdDirs) {
      try { fs.rmdirSync(createdDir); } catch { /* not empty or already gone */ }
    }
    if (err instanceof PresentationError) throw err;
    throw new PresentationError(500, `could not write capability: ${err instanceof Error ? err.message : 'unknown error'}`);
  }

  for (const file of files) {
    noteChange(dataDir, `modules/${author}/${name}/${file.rel}`, `module presentation added ${action}`);
  }
  noteChange(dataDir, `modules/${author}/${name}/module.yaml`, `module presentation added ${action}`);
  await flushVersioning();

  const module = await rescanModule(author, name);
  return {
    presentation: viewFromManifest(author, name, candidateManifest, candidateRaw, dir),
    module,
  };
}

export async function updatePresentation(
  dataDir: string,
  author: string,
  name: string,
  patch: unknown,
): Promise<PresentationUpdateResult> {
  const loaded = loadPrivateManifest(dataDir, author, name);
  const normalized = normalizePatch(patch);
  if (normalized.kind === 'add') {
    return addCapability(dataDir, author, name, loaded, normalized.action);
  }
  const { raw, manifest, manifestFile, stat, dir } = loaded;

  const declaredCommands = new Map(manifest.shell.commands.map((cmd) => [cmd.id, cmd]));
  for (const edit of normalized.commands) {
    if (!declaredCommands.has(edit.id)) {
      throw new PresentationError(400, `unknown command id "${edit.id}" for ${author}/${name} (only declared commands can be edited)`);
    }
  }

  let changed = false;
  const ensureRawShell = (): Record<string, unknown> => {
    if (!isPlainObject(raw.shell)) raw.shell = { version: 1 };
    const shell = raw.shell as Record<string, unknown>;
    if (shell.version === undefined) shell.version = 1;
    return shell;
  };

  if (normalized.app !== undefined && normalized.app !== manifest.shell.application) {
    ensureRawShell().app = normalized.app;
    changed = true;
  }
  if (normalized.launcher !== undefined && normalized.launcher !== manifest.shell.launcher) {
    ensureRawShell().launcher = normalized.launcher;
    changed = true;
  }
  for (const edit of normalized.commands) {
    const current = declaredCommands.get(edit.id)!;
    const rawCommands = isPlainObject(raw.shell) && Array.isArray((raw.shell as Record<string, unknown>).commands)
      ? ((raw.shell as Record<string, unknown>).commands as unknown[])
      : [];
    const rawCmd = rawCommands.find((item) => isPlainObject(item) && item.id === edit.id);
    if (!isPlainObject(rawCmd)) {
      throw new PresentationError(400, `unknown command id "${edit.id}" for ${author}/${name} (only declared commands can be edited)`);
    }
    if (edit.visible !== undefined && edit.visible !== current.visible) {
      rawCmd.visible = edit.visible;
      changed = true;
    }
    if (edit.enabled !== undefined && edit.enabled !== current.enabled) {
      rawCmd.enabled = edit.enabled;
      changed = true;
    }
  }

  let candidateManifest = manifest;
  if (changed) {
    const nextText = serializeYaml(raw);
    let candidateRaw: Record<string, unknown>;
    try {
      candidateRaw = parseYaml(nextText);
    } catch (err) {
      throw new PresentationError(400, `serialized manifest does not parse: ${err instanceof Error ? err.message : 'invalid yaml'}`);
    }
    try {
      candidateManifest = validateManifest(candidateRaw, name);
    } catch (err) {
      throw new PresentationError(400, `candidate manifest is invalid: ${err instanceof Error ? err.message : 'invalid manifest'}`);
    }
    const tmp = path.join(loaded.dir, `.module.yaml.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
    try {
      fs.writeFileSync(tmp, nextText, { encoding: 'utf8', mode: stat.mode & 0o777 });
      fs.renameSync(tmp, manifestFile);
    } catch (err) {
      try { fs.unlinkSync(tmp); } catch { /* temp already gone */ }
      throw new PresentationError(500, `could not write module manifest: ${err instanceof Error ? err.message : 'unknown error'}`);
    }
    noteChange(dataDir, `modules/${author}/${name}/module.yaml`, 'module presentation edited');
    await flushVersioning();
  }

  const module = await rescanModule(author, name);
  return { presentation: viewFromManifest(author, name, candidateManifest, raw, dir), module };
}

// ---------------------------------------------------------------- serializer

// Deterministic serializer for the yaml.ts subset. Nested maps and lists are
// emitted as indented blocks; scalar strings are JSON-quoted; arrays whose
// scalar items would collide with the parser's list-item map heuristic fall
// back to a one-line JSON array (the parser accepts inline JSON for values
// starting with [ or {). The output round-trips through parseYaml.

function serializeNumber(value: number): string {
  if (!Number.isFinite(value)) throw new Error('cannot serialize non-finite number');
  if (Object.is(value, -0)) return '-0';
  if (Number.isInteger(value)) {
    const s = String(value);
    if (/^-?\d+$/.test(s)) return s;
    return BigInt(value).toString();
  }
  const s = String(value);
  if (/^-?\d*\.\d+$/.test(s)) return s;
  const fixed = value.toFixed(20).replace(/0+$/, '').replace(/\.$/, '');
  if (/^-?\d*\.\d+$/.test(fixed)) return fixed;
  throw new Error(`cannot serialize number ${s} in the YAML subset`);
}

function scalarText(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return serializeNumber(value);
  if (typeof value === 'string') return JSON.stringify(value);
  throw new Error(`cannot serialize value of type ${typeof value}`);
}

function isScalarValue(value: unknown): boolean {
  return value === null || typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string';
}

function validateKey(key: string): void {
  if (!key || key.trim() !== key || key.includes(':') || key.includes('\n') || key.includes('\r') || key.startsWith('- ')) {
    throw new Error(`cannot serialize YAML key "${key}" in the module.yaml subset`);
  }
}

const LIST_MAP_RE = /^[^:\s][^:]*:(\s|$)/;

function arrayNeedsInline(items: unknown[]): boolean {
  for (const item of items) {
    if (typeof item === 'string') {
      if (LIST_MAP_RE.test(scalarText(item))) return true;
    } else if (Array.isArray(item)) {
      if (arrayNeedsInline(item)) return true;
    } else if (!isScalarValue(item) && !isPlainObject(item)) {
      throw new Error(`cannot serialize value of type ${typeof item}`);
    }
  }
  return false;
}

function emitMap(map: Record<string, unknown>, indent: number, lines: string[]): void {
  const prefix = ' '.repeat(indent);
  for (const key of Object.keys(map)) {
    validateKey(key);
    const value = map[key];
    if (value === undefined) throw new Error(`cannot serialize undefined for key "${key}"`);
    if (isScalarValue(value)) {
      lines.push(`${prefix}${key}: ${scalarText(value)}`);
    } else if (Array.isArray(value)) {
      if (!value.length) {
        lines.push(`${prefix}${key}: []`);
      } else if (arrayNeedsInline(value)) {
        lines.push(`${prefix}${key}: ${JSON.stringify(value)}`);
      } else {
        lines.push(`${prefix}${key}:`);
        emitList(value, indent + 2, lines);
      }
    } else if (isPlainObject(value)) {
      if (!Object.keys(value).length) {
        lines.push(`${prefix}${key}: {}`);
      } else {
        lines.push(`${prefix}${key}:`);
        emitMap(value, indent + 2, lines);
      }
    } else {
      throw new Error(`cannot serialize value of type ${typeof value}`);
    }
  }
}

function emitList(items: unknown[], indent: number, lines: string[]): void {
  const prefix = ' '.repeat(indent);
  for (const item of items) {
    if (isScalarValue(item)) {
      const text = scalarText(item);
      if (LIST_MAP_RE.test(text)) throw new Error(`cannot serialize scalar list item ${text} in the module.yaml subset`);
      lines.push(`${prefix}- ${text}`);
    } else if (Array.isArray(item)) {
      if (!item.length) {
        lines.push(`${prefix}- []`);
      } else if (arrayNeedsInline(item)) {
        lines.push(`${prefix}- ${JSON.stringify(item)}`);
      } else {
        lines.push(`${prefix}-`);
        emitList(item, indent + 2, lines);
      }
    } else if (isPlainObject(item)) {
      const keys = Object.keys(item);
      if (!keys.length) {
        lines.push(`${prefix}- {}`);
        continue;
      }
      const first = keys[0];
      validateKey(first);
      const firstValue = item[first];
      if (firstValue === undefined) throw new Error(`cannot serialize undefined for key "${first}"`);
      if (isScalarValue(firstValue)) {
        lines.push(`${prefix}- ${first}: ${scalarText(firstValue)}`);
      } else if (Array.isArray(firstValue)) {
        if (!firstValue.length) {
          lines.push(`${prefix}- ${first}: []`);
        } else if (arrayNeedsInline(firstValue)) {
          lines.push(`${prefix}- ${first}: ${JSON.stringify(firstValue)}`);
        } else {
          lines.push(`${prefix}- ${first}:`);
          emitList(firstValue, indent + 4, lines);
        }
      } else if (isPlainObject(firstValue)) {
        if (!Object.keys(firstValue).length) {
          lines.push(`${prefix}- ${first}: {}`);
        } else {
          lines.push(`${prefix}- ${first}:`);
          emitMap(firstValue, indent + 4, lines);
        }
      } else {
        throw new Error(`cannot serialize value of type ${typeof firstValue}`);
      }
      if (keys.length > 1) {
        const rest: Record<string, unknown> = {};
        for (const key of keys.slice(1)) rest[key] = item[key];
        emitMap(rest, indent + 2, lines);
      }
    } else {
      throw new Error(`cannot serialize value of type ${typeof item}`);
    }
  }
}

export function serializeYaml(value: Record<string, unknown>): string {
  if (!isPlainObject(value)) throw new Error('YAML document must be a map');
  const keys = Object.keys(value);
  if (!keys.length) return '\n';
  const lines: string[] = [];
  emitMap(value, 0, lines);
  return lines.join('\n') + '\n';
}

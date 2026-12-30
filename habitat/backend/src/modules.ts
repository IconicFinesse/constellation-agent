// The backend module host (Phase 2B Step 2). Constellation Agent is modules
// all the way down; this is where the backend learns that:
//   - DISCOVERY: folders at modules/<author>/<name>/ under two roots — the
//     image root (shipped, read-only) and the writable root (L1). Files
//     resolve per-file, writable shadows image (v1's rule).
//   - MANIFEST: a thin module.yaml read from the folder. Its `tools`
//     declaration is the one strict schema — the gate classifies a module
//     tool from the declaration alone, without running module code.
//   - SERVER HALVES: TypeScript, compiled at load (cached in .module-cache,
//     OUTSIDE the git-tracked trees), loaded through a restricted require:
//     the broker + the module's own files, nothing else (D-2B-10, enforced).
//   - TOOLS + HOOKS: handlers bind to declarations; hooks fire through
//     fail-isolated runners that write their firings to the trail.
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { execFile } from 'child_process';
import { parseYaml } from './yaml';
import { ToolManifest, setModuleTools, TOOLS } from './tools';
import { TrailStep } from './types';

// ---------------------------------------------------------------- manifest

export interface DeclaredTool {
  name: string;
  description: string;
  reach: 'storage' | 'workspace' | 'network' | 'sandbox';
  gate: 'safe' | 'gated';
  parameters: Record<string, unknown>;
  timeoutMs: number;
}

/** A configurable field offered by a Desktop widget instance. */
export interface DeclaredWidgetConfigField {
  key: string;
  label: string;
  type: 'text' | 'textarea' | 'toggle' | 'select' | 'number';
  default?: string | number | boolean;
  options?: string[];
  placeholder?: string;
  description?: string;
}

/** A Desktop/Space widget representation (0.110.0): a fragment the module
 *  offers to the protected Desktop canvas and the widget library. The
 *  fragment lives at ext/widgets/<id>.html (legacy ext/tiles/<id>.html
 *  remains readable for older private modules); its root may carry
 *  data-panel-store like a seam fragment. `multiple` allows more than one
 *  placement; `config` declares per-instance fields; `companion` marks a
 *  widget owned by an application that can open its full app. */
export interface DeclaredWidget {
  id: string;
  title: string;
  description: string;
  icon: string;
  spans: number[];
  multiple: boolean;
  config: DeclaredWidgetConfigField[];
  companion: boolean;
}

/** One Settings pane contributed by a module (OS shell v1). Settings owns
 *  navigation/presentation and mounts the pane with the contributor's own
 *  compiled store and brokered API; `view`/`store` are safe root-level
 *  filenames inside the module. */
export interface SettingsPaneContribution {
  id: string;
  title: string;
  description: string;
  icon: string;
  order: number;
  view: string;
  store: string | null;
  category: string;
  keywords: string[];
}

export interface ShellCommandAction {
  kind: 'route' | 'system' | 'event';
  route?: string;
  system?: string;
  event?: string;
}

export interface ShellCommandContribution {
  id: string;
  title: string;
  description: string;
  icon: string;
  category: string;
  order: number;
  shortcut: string;
  keywords: string[];
  visible: boolean;
  enabled: boolean;
  action: ShellCommandAction;
}

export interface ShellMenuContribution {
  id: string;
  title: string;
  order: number;
  commands: string[];
}

export interface ShellStatusContribution {
  id: string;
  title: string;
  description: string;
  icon: string;
  order: number;
  visible: boolean;
  command: string | null;
}

/** One declared context provider (Constellation OS Item 5). Providers
 *  publish concise summaries through host.shell.publishContext() at runtime;
 *  the declaration names the permitted same-module commands (actions) that
 *  may accompany the summary. Provenance is always the contributing module. */
export interface ShellContextContribution {
  id: string;
  title: string;
  description: string;
  commands: string[];
}

/** The initial versioned shell presentation contract. `application` and
 *  `launcher` are backend-derived for legacy manifests (a routed view is an
 *  app) and explicit when a `shell:` map is present. */
export interface ShellPresentation {
  version: 1;
  application: boolean;
  launcher: boolean;
  settings: SettingsPaneContribution[];
  commands: ShellCommandContribution[];
  menus: ShellMenuContribution[];
  status: ShellStatusContribution[];
  context: ShellContextContribution[];
}

export interface ModuleManifest {
  title: string;
  description: string;
  icon: string;
  color: string;
  view: string | null;
  citizenView: string | null;
  store: string | null;
  server: string | null;
  surfaces: string[];
  seams: string[];
  tools: DeclaredTool[];
  widgets: DeclaredWidget[];
  /** Spaces surface instancing declaration (OS Item 4): `multi` (default)
   *  allows several surface instances of this module/app in a Space;
   *  `singleton` refuses a second placement in the same Space. */
  instances: 'multi' | 'singleton';
  shell: ShellPresentation;
  /** Internal: distinguishes a legacy inferred declaration from an explicit
   *  `shell:` map so explicit app declarations can reject missing files. */
  shellExplicit: boolean;
}

const REACHES = new Set(['storage', 'workspace', 'network', 'sandbox']);
const NAME_RE = /^[a-z][a-z0-9_]*$/;
const SHELL_KEYS = new Set(['version', 'app', 'launcher', 'settings', 'commands', 'menus', 'status', 'context']);
const SETTINGS_KEYS = new Set(['id', 'title', 'description', 'icon', 'order', 'view', 'store', 'category', 'keywords']);
const COMMAND_KEYS = new Set(['id', 'title', 'description', 'icon', 'category', 'order', 'shortcut', 'keywords', 'visible', 'enabled', 'action']);
const ACTION_KEYS = new Set(['kind', 'route', 'system', 'event']);
const MENU_KEYS = new Set(['id', 'title', 'order', 'commands']);
const STATUS_KEYS = new Set(['id', 'title', 'description', 'icon', 'order', 'visible', 'command']);
const CONTEXT_KEYS = new Set(['id', 'title', 'description', 'commands']);
const SYSTEM_ACTIONS = new Set(['about', 'sign-out']);

function shellOrder(value: unknown, fallback: number, label: string): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < -10000 || value > 10000) {
    throw new Error(`${label}: order must be an integer between -10000 and 10000`);
  }
  return value;
}

function shellBool(value: unknown, fallback: boolean, label: string): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') throw new Error(`${label} must be true or false`);
  return value;
}

function shellStringList(value: unknown, label: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((x) => typeof x !== 'string' || !x.trim())) {
    throw new Error(`${label} must be a list of non-empty strings`);
  }
  return (value as string[]).map((x) => x.trim());
}

function safePaneFile(value: unknown, ext: '.html' | '.ts', field: string): string {
  if (typeof value !== 'string' || !value || value.includes('..') || value.includes('/') || value.includes('\\')
    || path.basename(value) !== value || value.startsWith('.') || !new RegExp(`^[A-Za-z0-9._-]+\\${ext}$`).test(value)) {
    throw new Error(`${field} must be a safe root-level ${ext} filename`);
  }
  return value;
}

function validateShellDeclaration(raw: Record<string, unknown>): { shell: ShellPresentation; explicit: boolean } {
  const hasView = typeof raw.view === 'string' && raw.view.trim().length > 0;
  if (raw.shell === undefined || raw.shell === null) {
    return { shell: { version: 1, application: hasView, launcher: hasView, settings: [], commands: [], menus: [], status: [], context: [] }, explicit: false };
  }
  if (typeof raw.shell !== 'object' || Array.isArray(raw.shell)) throw new Error('shell must be a map');
  const decl = raw.shell as Record<string, unknown>;
  for (const key of Object.keys(decl)) {
    if (!SHELL_KEYS.has(key)) throw new Error(`shell: unsupported field "${key}" in version 1`);
  }
  if (decl.version !== 1) throw new Error('shell.version must be 1');

  let application = hasView;
  if (decl.app !== undefined) {
    if (typeof decl.app !== 'boolean') throw new Error('shell.app must be true or false');
    application = decl.app;
  }
  if (application && !hasView) throw new Error('shell.app requires a view');
  let launcher = application;
  if (decl.launcher !== undefined) {
    if (typeof decl.launcher !== 'boolean') throw new Error('shell.launcher must be true or false');
    launcher = decl.launcher;
  }
  if (launcher && !application) throw new Error('shell.launcher requires shell.app');

  const settings: SettingsPaneContribution[] = [];
  if (decl.settings !== undefined && decl.settings !== null) {
    if (!Array.isArray(decl.settings)) throw new Error('shell.settings must be a list');
    const seen = new Set<string>();
    for (let i = 0; i < decl.settings.length; i++) {
      const item = decl.settings[i];
      const prefix = `shell.settings[${i}]`;
      if (typeof item !== 'object' || item === null || Array.isArray(item)) throw new Error(`${prefix} must be a map`);
      const pane = item as Record<string, unknown>;
      for (const key of Object.keys(pane)) {
        if (!SETTINGS_KEYS.has(key)) throw new Error(`${prefix}: unsupported field "${key}" in version 1`);
      }
      const id = typeof pane.id === 'string' ? pane.id : '';
      if (!/^[a-z][a-z0-9_-]*$/.test(id)) throw new Error(`${prefix}: id invalid: "${id}" (lowercase identifier)`);
      if (seen.has(id)) throw new Error(`${prefix}: id duplicated: "${id}"`);
      seen.add(id);
      if (typeof pane.title !== 'string' || !pane.title.trim()) throw new Error(`${prefix}: title required`);
      const description = pane.description === undefined ? '' : pane.description;
      if (typeof description !== 'string') throw new Error(`${prefix}: description must be a string`);
      const icon = pane.icon === undefined ? '' : pane.icon;
      if (typeof icon !== 'string') throw new Error(`${prefix}: icon must be a string`);
      let order = 100;
      if (pane.order !== undefined) {
        if (typeof pane.order !== 'number' || !Number.isInteger(pane.order) || pane.order < -10000 || pane.order > 10000) {
          throw new Error(`${prefix}: order must be an integer between -10000 and 10000`);
        }
        order = pane.order;
      }
      const view = safePaneFile(pane.view, '.html', `${prefix}: view`);
      const store = pane.store === undefined || pane.store === null
        ? null
        : safePaneFile(pane.store, '.ts', `${prefix}: store`);
      const category = pane.category === undefined ? 'Modules' : pane.category;
      if (typeof category !== 'string' || !category.trim()) throw new Error(`${prefix}: category must be a non-empty string`);
      const keywords = shellStringList(pane.keywords, `${prefix}: keywords`);
      settings.push({ id, title: pane.title.trim(), description, icon, order, view, store, category: category.trim(), keywords });
    }
  }

  const commands: ShellCommandContribution[] = [];
  const commandIds = new Set<string>();
  if (decl.commands !== undefined && decl.commands !== null) {
    if (!Array.isArray(decl.commands)) throw new Error('shell.commands must be a list');
    for (let i = 0; i < decl.commands.length; i++) {
      const item = decl.commands[i];
      const prefix = `shell.commands[${i}]`;
      if (typeof item !== 'object' || item === null || Array.isArray(item)) throw new Error(`${prefix} must be a map`);
      const cmd = item as Record<string, unknown>;
      for (const key of Object.keys(cmd)) if (!COMMAND_KEYS.has(key)) throw new Error(`${prefix}: unsupported field "${key}" in version 1`);
      const id = typeof cmd.id === 'string' ? cmd.id : '';
      if (!/^[a-z][a-z0-9-]*$/.test(id)) throw new Error(`${prefix}: id invalid: "${id}" (lowercase identifier)`);
      if (commandIds.has(id)) throw new Error(`${prefix}: id duplicated: "${id}"`);
      commandIds.add(id);
      if (typeof cmd.title !== 'string' || !cmd.title.trim()) throw new Error(`${prefix}: title required`);
      const description = typeof cmd.description === 'string' ? cmd.description : '';
      const icon = typeof cmd.icon === 'string' ? cmd.icon : '';
      const category = typeof cmd.category === 'string' && cmd.category.trim() ? cmd.category.trim() : 'General';
      const order = shellOrder(cmd.order, 100, prefix);
      const shortcut = cmd.shortcut === undefined ? '' : cmd.shortcut;
      if (typeof shortcut !== 'string' || shortcut.length > 32) throw new Error(`${prefix}: shortcut must be a short string`);
      const keywords = shellStringList(cmd.keywords, `${prefix}: keywords`);
      const visible = shellBool(cmd.visible, true, `${prefix}: visible`);
      const enabled = shellBool(cmd.enabled, true, `${prefix}: enabled`);
      if (typeof cmd.action !== 'object' || cmd.action === null || Array.isArray(cmd.action)) throw new Error(`${prefix}: action must be a map`);
      const act = cmd.action as Record<string, unknown>;
      for (const key of Object.keys(act)) if (!ACTION_KEYS.has(key)) throw new Error(`${prefix}.action: unsupported field "${key}" in version 1`);
      const kind = act.kind;
      const action: ShellCommandAction = { kind: kind as ShellCommandAction['kind'] };
      if (kind === 'route') {
        if (typeof act.route !== 'string' || !act.route.startsWith('#/') || act.route.length > 2000 || /[\r\n]/.test(act.route)) throw new Error(`${prefix}.action: route must be a safe "#/" hash route`);
        action.route = act.route;
      } else if (kind === 'system') {
        if (typeof act.system !== 'string' || !SYSTEM_ACTIONS.has(act.system)) throw new Error(`${prefix}.action: system must be about or sign-out`);
        action.system = act.system;
      } else if (kind === 'event') {
        if (typeof act.event !== 'string' || !/^[a-z0-9][a-z0-9_.-]*\.[a-z0-9_.-]+$/.test(act.event) || act.event.length > 160) throw new Error(`${prefix}.action: event must be a namespaced event name`);
        action.event = act.event;
      } else throw new Error(`${prefix}.action.kind must be route, system or event`);
      commands.push({ id, title: cmd.title.trim(), description, icon, category, order, shortcut: shortcut.trim(), keywords, visible, enabled, action });
    }
  }

  const menus: ShellMenuContribution[] = [];
  const menuIds = new Set<string>();
  if (decl.menus !== undefined && decl.menus !== null) {
    if (!Array.isArray(decl.menus)) throw new Error('shell.menus must be a list');
    for (let i = 0; i < decl.menus.length; i++) {
      const item = decl.menus[i];
      const prefix = `shell.menus[${i}]`;
      if (typeof item !== 'object' || item === null || Array.isArray(item)) throw new Error(`${prefix} must be a map`);
      const menu = item as Record<string, unknown>;
      for (const key of Object.keys(menu)) if (!MENU_KEYS.has(key)) throw new Error(`${prefix}: unsupported field "${key}" in version 1`);
      const id = typeof menu.id === 'string' ? menu.id : '';
      if (!/^[a-z][a-z0-9-]*$/.test(id)) throw new Error(`${prefix}: id invalid: "${id}" (lowercase identifier)`);
      if (menuIds.has(id)) throw new Error(`${prefix}: id duplicated: "${id}"`);
      menuIds.add(id);
      if (typeof menu.title !== 'string' || !menu.title.trim()) throw new Error(`${prefix}: title required`);
      const order = shellOrder(menu.order, 100, prefix);
      if (!Array.isArray(menu.commands) || !menu.commands.length || menu.commands.some((x) => typeof x !== 'string')) throw new Error(`${prefix}: commands must be a non-empty list`);
      const refs: string[] = [];
      for (const ref of menu.commands as string[]) {
        if (!commandIds.has(ref)) throw new Error(`${prefix}: unknown command "${ref}"`);
        if (refs.includes(ref)) throw new Error(`${prefix}: duplicate command "${ref}"`);
        refs.push(ref);
      }
      menus.push({ id, title: menu.title.trim(), order, commands: refs });
    }
  }

  const status: ShellStatusContribution[] = [];
  const statusIds = new Set<string>();
  if (decl.status !== undefined && decl.status !== null) {
    if (!Array.isArray(decl.status)) throw new Error('shell.status must be a list');
    for (let i = 0; i < decl.status.length; i++) {
      const item = decl.status[i];
      const prefix = `shell.status[${i}]`;
      if (typeof item !== 'object' || item === null || Array.isArray(item)) throw new Error(`${prefix} must be a map`);
      const entry = item as Record<string, unknown>;
      for (const key of Object.keys(entry)) if (!STATUS_KEYS.has(key)) throw new Error(`${prefix}: unsupported field "${key}" in version 1`);
      const id = typeof entry.id === 'string' ? entry.id : '';
      if (!/^[a-z][a-z0-9-]*$/.test(id)) throw new Error(`${prefix}: id invalid: "${id}" (lowercase identifier)`);
      if (statusIds.has(id)) throw new Error(`${prefix}: id duplicated: "${id}"`);
      statusIds.add(id);
      if (typeof entry.title !== 'string' || !entry.title.trim()) throw new Error(`${prefix}: title required`);
      const description = typeof entry.description === 'string' ? entry.description : '';
      const icon = typeof entry.icon === 'string' ? entry.icon : '';
      const order = shellOrder(entry.order, 100, prefix);
      const visible = shellBool(entry.visible, true, `${prefix}: visible`);
      let command: string | null = null;
      if (entry.command !== undefined && entry.command !== null) {
        if (typeof entry.command !== 'string' || !commandIds.has(entry.command)) throw new Error(`${prefix}: unknown command "${String(entry.command)}"`);
        command = entry.command;
      }
      status.push({ id, title: entry.title.trim(), description, icon, order, visible, command });
    }
  }
  const context: ShellContextContribution[] = [];
  const contextIds = new Set<string>();
  if (decl.context !== undefined && decl.context !== null) {
    if (!Array.isArray(decl.context)) throw new Error('shell.context must be a list');
    for (let i = 0; i < decl.context.length; i++) {
      const item = decl.context[i];
      const prefix = `shell.context[${i}]`;
      if (typeof item !== 'object' || item === null || Array.isArray(item)) throw new Error(`${prefix} must be a map`);
      const entry = item as Record<string, unknown>;
      for (const key of Object.keys(entry)) if (!CONTEXT_KEYS.has(key)) throw new Error(`${prefix}: unsupported field "${key}" in version 1`);
      const id = typeof entry.id === 'string' ? entry.id : '';
      if (!/^[a-z][a-z0-9_-]*$/.test(id)) throw new Error(`${prefix}: id invalid: "${id}" (lowercase identifier)`);
      if (contextIds.has(id)) throw new Error(`${prefix}: id duplicated: "${id}"`);
      contextIds.add(id);
      if (typeof entry.title !== 'string' || !entry.title.trim()) throw new Error(`${prefix}: title required`);
      const description = entry.description === undefined ? '' : entry.description;
      if (typeof description !== 'string') throw new Error(`${prefix}: description must be a string`);
      const refs: string[] = [];
      if (entry.commands !== undefined && entry.commands !== null) {
        if (!Array.isArray(entry.commands)) throw new Error(`${prefix}: commands must be a list`);
        for (const ref of entry.commands) {
          if (typeof ref !== 'string' || !commandIds.has(ref)) throw new Error(`${prefix}: unknown command "${String(ref)}"`);
          if (refs.includes(ref)) throw new Error(`${prefix}: duplicate command "${ref}"`);
          refs.push(ref);
        }
      }
      context.push({ id, title: entry.title.trim(), description, commands: refs });
    }
  }
  return { shell: { version: 1, application, launcher, settings, commands, menus, status, context }, explicit: true };
}

/** Validate a parsed module.yaml. Returns the manifest, or throws with the
 *  reason — strict exactly where the declaration touches the gate. */
export function validateManifest(raw: Record<string, unknown>, folderName: string): ModuleManifest {
  const str = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d);
  const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const tools: DeclaredTool[] = [];
  if (raw.tools !== undefined && raw.tools !== null) {
    if (!Array.isArray(raw.tools)) throw new Error('tools must be a list');
    for (const t of raw.tools as Record<string, unknown>[]) {
      if (typeof t !== 'object' || t === null) throw new Error('each tool must be a map');
      const name = str(t.name);
      if (!NAME_RE.test(name)) throw new Error(`tool name invalid: "${name}" (lowercase identifier)`);
      if (typeof t.description !== 'string' || !t.description) throw new Error(`tool ${name}: description required`);
      if (!REACHES.has(str(t.reach))) throw new Error(`tool ${name}: reach must be storage|workspace|network|sandbox`);
      if (t.gate !== 'safe' && t.gate !== 'gated') throw new Error(`tool ${name}: gate must be safe|gated`);
      let parameters: Record<string, unknown> = { type: 'object', properties: {} };
      if (t.parameters !== undefined && t.parameters !== null) {
        if (typeof t.parameters !== 'object' || Array.isArray(t.parameters)) throw new Error(`tool ${name}: parameters must be a JSON schema map`);
        parameters = t.parameters as Record<string, unknown>;
      }
      tools.push({
        name, description: t.description as string,
        reach: str(t.reach) as DeclaredTool['reach'], gate: t.gate as DeclaredTool['gate'],
        parameters, timeoutMs: typeof t.timeoutMs === 'number' && t.timeoutMs > 0 ? t.timeoutMs : 30_000,
      });
    }
  }
  if (raw.widgets !== undefined && raw.widgets !== null && raw.tiles !== undefined && raw.tiles !== null) {
    throw new Error('declare widgets or legacy tiles, not both');
  }
  const widgetsRaw = raw.widgets !== undefined && raw.widgets !== null ? raw.widgets : raw.tiles;
  const widgets: DeclaredWidget[] = [];
  const widgetCompanionFlags: (boolean | undefined)[] = [];
  if (widgetsRaw !== undefined && widgetsRaw !== null) {
    if (!Array.isArray(widgetsRaw)) throw new Error('widgets must be a list');
    const seenWidgets = new Set<string>();
    for (const w of widgetsRaw as Record<string, unknown>[]) {
      if (typeof w !== 'object' || w === null) throw new Error('each widget must be a map');
      const id = str(w.id);
      if (!/^[a-z][a-z0-9_-]*$/.test(id)) throw new Error(`widget id invalid: "${id}" (lowercase identifier)`);
      if (seenWidgets.has(id)) throw new Error(`widget id duplicated: "${id}"`);
      seenWidgets.add(id);
      if (typeof w.title !== 'string' || !w.title) throw new Error(`widget ${id}: title required`);
      let spans = [1];
      if (w.spans !== undefined && w.spans !== null) {
        if (!Array.isArray(w.spans) || !w.spans.length) throw new Error(`widget ${id}: spans must be a non-empty list`);
        spans = [];
        for (const s of w.spans as unknown[]) {
          if (s !== 1 && s !== 2 && s !== 4) throw new Error(`widget ${id}: spans must be 1, 2 or 4`);
          if (!spans.includes(s)) spans.push(s);
        }
        spans.sort((a, b) => a - b);
      }
      let multiple = true;
      if (w.multiple !== undefined) {
        if (typeof w.multiple !== 'boolean') throw new Error(`widget ${id}: multiple must be true or false`);
        multiple = w.multiple;
      }
      let companionFlag: boolean | undefined;
      if (w.companion !== undefined) {
        if (typeof w.companion !== 'boolean') throw new Error(`widget ${id}: companion must be true or false`);
        companionFlag = w.companion;
      }
      const config: DeclaredWidgetConfigField[] = [];
      if (w.config !== undefined && w.config !== null) {
        if (!Array.isArray(w.config)) throw new Error(`widget ${id}: config must be a list`);
        const seenConfig = new Set<string>();
        const CONFIG_TYPES = new Set(['text', 'textarea', 'toggle', 'select', 'number']);
        for (const c of w.config as Record<string, unknown>[]) {
          if (typeof c !== 'object' || c === null) throw new Error(`widget ${id}: each config field must be a map`);
          const key = str(c.key);
          if (!/^[a-z][a-z0-9_]*$/.test(key)) throw new Error(`widget ${id}: config key invalid: "${key}"`);
          if (seenConfig.has(key)) throw new Error(`widget ${id}: config key duplicated: "${key}"`);
          seenConfig.add(key);
          if (typeof c.label !== 'string' || !c.label) throw new Error(`widget ${id} config ${key}: label required`);
          const type = str(c.type, 'text');
          if (!CONFIG_TYPES.has(type)) throw new Error(`widget ${id} config ${key}: type must be text|textarea|toggle|select|number`);
          const options: string[] = [];
          if (c.options !== undefined && c.options !== null) {
            if (type !== 'select') throw new Error(`widget ${id} config ${key}: options only allowed for select`);
            if (!Array.isArray(c.options)) throw new Error(`widget ${id} config ${key}: options must be a list`);
            for (const opt of c.options as unknown[]) {
              if (typeof opt !== 'string' || !opt) throw new Error(`widget ${id} config ${key}: options must be non-empty strings`);
              if (!options.includes(opt)) options.push(opt);
            }
            if (!options.length) throw new Error(`widget ${id} config ${key}: select requires options`);
          }
          if (type === 'select' && !options.length) throw new Error(`widget ${id} config ${key}: select requires options`);
          const field: DeclaredWidgetConfigField = { key, label: c.label as string, type: type as DeclaredWidgetConfigField['type'] };
          if (options.length) field.options = options;
          if (c.placeholder !== undefined) {
            if (typeof c.placeholder !== 'string') throw new Error(`widget ${id} config ${key}: placeholder must be a string`);
            field.placeholder = c.placeholder;
          }
          if (c.description !== undefined) {
            if (typeof c.description !== 'string') throw new Error(`widget ${id} config ${key}: description must be a string`);
            field.description = c.description;
          }
          if (c.default !== undefined) {
            const def = c.default;
            const ok = type === 'toggle' ? typeof def === 'boolean'
              : type === 'number' ? typeof def === 'number' && Number.isFinite(def)
              : typeof def === 'string';
            if (!ok) throw new Error(`widget ${id} config ${key}: default does not match ${type}`);
            if (type === 'select' && !options.includes(def as string)) throw new Error(`widget ${id} config ${key}: default must be one of the options`);
            field.default = def as string | number | boolean;
          } else if (type === 'toggle') {
            field.default = false;
          } else if (type === 'number') {
            field.default = 0;
          } else if (type === 'select') {
            field.default = options[0];
          } else {
            field.default = '';
          }
          config.push(field);
        }
      }
      widgets.push({
        id, title: w.title as string,
        description: str(w.description),
        icon: str(w.icon), spans, multiple, config, companion: false,
      });
      widgetCompanionFlags.push(companionFlag);
    }
  }
  const validatedShell = validateShellDeclaration(raw);
  widgets.forEach((w, i) => {
    w.companion = widgetCompanionFlags[i] ?? validatedShell.shell.application;
  });
  let instances: 'multi' | 'singleton' = 'multi';
  if (raw.instances !== undefined && raw.instances !== null) {
    if (raw.instances !== 'multi' && raw.instances !== 'singleton') {
      throw new Error('instances must be multi or singleton');
    }
    instances = raw.instances;
  }
  return {
    title: str(raw.title, folderName), description: str(raw.description), icon: str(raw.icon), color: str(raw.color),
    view: typeof raw.view === 'string' ? raw.view : null,
    citizenView: typeof raw.citizenView === 'string' ? raw.citizenView : null,
    store: typeof raw.store === 'string' ? raw.store : null,
    server: typeof raw.server === 'string' ? raw.server : null,
    surfaces: strList(raw.surfaces), seams: strList(raw.seams), tools, widgets, instances,
    shell: validatedShell.shell, shellExplicit: validatedShell.explicit,
  };
}

// ---------------------------------------------------------------- storage

function resolveInside(root: string, rel: string): string {
  const full = path.resolve(root, rel.replace(/^\/+/, ''));
  if (full !== root && !full.startsWith(root + path.sep)) throw new Error(`path escapes its root: ${rel}`);
  return full;
}

export interface ModuleStorage {
  read(rel: string): Promise<string | null>;
  write(rel: string, content: string): Promise<void>;
  list(rel?: string): Promise<string[]>;
  delete(rel: string): Promise<void>;
}

function makeStorage(root: string): ModuleStorage {
  fs.mkdirSync(root, { recursive: true });
  return {
    async read(rel) { try { return fs.readFileSync(resolveInside(root, rel), 'utf8'); } catch { return null; } },
    async write(rel, content) { const f = resolveInside(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, content); },
    async list(rel = '') { try { return fs.readdirSync(resolveInside(root, rel)); } catch { return []; } },
    async delete(rel) { fs.unlinkSync(resolveInside(root, rel)); },
  };
}

/** The module's own storage root (Phase 4 Step 6's door reads here). */
export function moduleStorageRoot(dataDir: string, author: string, name: string): string {
  return path.join(dataDir, 'module-data', author, name);
}

// ---------------------------------------------------------------- host

export type HookPoint = 'prompt:start' | 'prompt:end' | 'dispatch:pre' | 'dispatch:post';

export interface ModuleInfo {
  id: string;
  author: string;
  name: string;
  title: string;
  description: string;
  icon: string;
  color: string;
  layers: string[];
  status: 'loaded' | 'error' | 'no-manifest';
  loadError: string | null;
  warnings: string[];
  tools: { name: string; gate: string; reach: string; handled: boolean }[];
  widgets: DeclaredWidget[];
  hooks: string[];
  surfaces: string[];
  seams: string[];
  /** Module-declared Spaces instancing behavior (default multi). */
  instances: 'multi' | 'singleton';
  hasView: boolean;
  citizenView: string | null;
  hasServer: boolean;
  hasStore: boolean;
  storeFile: string | null;
  shell: ShellPresentation;
  contributions: { seam: string; path: string }[];
}

interface LoadedModule {
  info: ModuleInfo;
  manifest: ModuleManifest | null;
  toolManifests: ToolManifest[];
  hooks: Map<HookPoint, { moduleId: string; fn: (...args: never[]) => Promise<unknown> }[]>;
}

export interface HostOptions {
  /** Optional test/shipped fallback root. The runtime image carries no
   *  product modules; production uses productRoot (L1) only. */
  imageRoot?: string;
  /** Editable product modules (`<dataDir>/system/modules`) when the
   *  system layer is bootstrapped. Product `_core` wins over image. */
  productRoot?: string;
  /** Private user modules (`<dataDir>/modules`); never owns `_core`. */
  writableRoot: string;
  dataDir: string;
  cacheDir: string;
}

const AUTHOR_RE = /^[A-Za-z0-9_-]+$/;
const NAME_DIR_RE = /^[A-Za-z0-9_-]+$/;

export class ModuleHost {
  private modules = new Map<string, LoadedModule>();
  private infos: ModuleInfo[] = [];
  private entryCompiles = new Map<string, Promise<string>>();

  constructor(private opts: HostOptions) {}

  listModules(): ModuleInfo[] { return this.infos; }

  /** Resolve one module file per-file across the roots that may own it. */
  resolveFile(author: string, name: string, rel: string): { file: string; layer: string } | null {
    const roots: [string, string][] = [];
    if (author !== '_core') roots.push(['writable', this.opts.writableRoot]);
    if (this.opts.productRoot) roots.push(['system', this.opts.productRoot]);
    if (this.opts.imageRoot) roots.push(['image', this.opts.imageRoot]);
    for (const [layer, root] of roots) {
      try {
        const full = resolveInside(path.join(root, author, name), rel);
        if (fs.existsSync(full) && fs.statSync(full).isFile()) return { file: full, layer };
      } catch { /* escape attempt: not in this root */ }
    }
    return null;
  }

  async scan(commit = true): Promise<ModuleInfo[]> {
    const found = new Map<string, { author: string; name: string; layers: string[] }>();
    const roots: [string, string][] = [];
    if (this.opts.imageRoot) roots.push(['image', this.opts.imageRoot]);
    if (this.opts.productRoot) roots.push(['system', this.opts.productRoot]);
    roots.push(['writable', this.opts.writableRoot]);
    for (const [layer, root] of roots) {
      let authors: string[] = [];
      try { authors = fs.readdirSync(root); } catch { continue; }
      for (const author of authors) {
        if (!AUTHOR_RE.test(author)) continue;
        // `_core` is product-owned: a private folder of that author never registers.
        if (layer === 'writable' && author === '_core') continue;
        let names: string[] = [];
        try { names = fs.readdirSync(path.join(root, author)); } catch { continue; }
        for (const name of names) {
          if (!NAME_DIR_RE.test(name)) continue;
          if (!fs.statSync(path.join(root, author, name)).isDirectory()) continue;
          const id = `${author}/${name}`;
          const entry = found.get(id) ?? { author, name, layers: [] };
          entry.layers.push(layer);
          found.set(id, entry);
        }
      }
    }

    const next = new Map<string, LoadedModule>();
    const infos: ModuleInfo[] = [];
    const allToolManifests: ToolManifest[] = [];
    for (const { author, name, layers } of [...found.values()].sort((a, b) => `${a.author}/${a.name}`.localeCompare(`${b.author}/${b.name}`))) {
      const loaded = await this.loadModule(author, name, layers);
      next.set(loaded.info.id, loaded);
      infos.push(loaded.info);
      allToolManifests.push(...loaded.toolManifests);
    }
    this.modules = next;
    this.infos = infos;
    if (commit) setModuleTools(allToolManifests);
    return infos;
  }

  /** Release/edit activation gate: scan a candidate root set and compile
   *  every server half plus every browser store source it can identify.
   *  Throws before anything is promoted when a module cannot load. */
  async validateAll(): Promise<void> {
    const infos = await this.scan(false);
    const errors = infos.filter((i) => i.status === 'error').map((i) => `${i.id}: ${i.loadError ?? 'load failed'}`);
    if (errors.length) throw new Error(`module validation failed: ${errors.slice(0, 4).join('; ')}`);
    for (const info of infos) {
      const loaded = this.modules.get(info.id);
      const manifest = loaded?.manifest;
      if (!manifest) continue;
      if (manifest.store) {
        try { await this.compileEntry(info.author, info.name, manifest.store, 'store'); }
        catch (err) { errors.push(`${info.id}: ${err instanceof Error ? err.message.split('\n')[0] : 'store compile failed'}`); }
      }
      // Panel stores are standalone .ts files served by compiledStoreFile;
      // compile every other host-side source so broken declared panels fail
      // activation rather than appearing as a 404 later.
      const seen = new Set<string>();
      const roots = [this.opts.productRoot, this.opts.imageRoot, this.opts.writableRoot].filter(Boolean) as string[];
      for (const root of roots) {
        let files: string[] = [];
        try { files = fs.readdirSync(path.join(root, info.author, info.name)); } catch { continue; }
        for (const f of files) {
          if (!f.endsWith('.ts') || f === manifest.server || f === manifest.store || seen.has(f)) continue;
          seen.add(f);
          let src = '';
          try { src = fs.readFileSync(path.join(root, info.author, info.name, f), 'utf8'); } catch { continue; }
          if (src.includes("'ca:broker'") || src.includes('"ca:broker"')) continue;
          try { await this.compileEntry(info.author, info.name, f, 'store'); }
          catch (err) { errors.push(`${info.id}/${f}: ${err instanceof Error ? err.message.split('\n')[0] : 'store compile failed'}`); }
        }
      }
    }
    if (errors.length) throw new Error(`module validation failed: ${errors.slice(0, 4).join('; ')}`);
  }

  private async loadModule(author: string, name: string, layers: string[]): Promise<LoadedModule> {
    const id = `${author}/${name}`;
    const info: ModuleInfo = {
      id, author, name, title: name, description: '', icon: '', color: '', layers,
      status: 'loaded', loadError: null, warnings: [], tools: [], widgets: [], hooks: [],
      surfaces: [], seams: [], instances: 'multi', hasView: false, citizenView: null, hasServer: false, hasStore: false, storeFile: null,
      shell: { version: 1, application: false, launcher: false, settings: [], commands: [], menus: [], status: [], context: [] }, contributions: [],
    };
    const hooks = new Map<HookPoint, { moduleId: string; fn: (...args: never[]) => Promise<unknown> }[]>();
    const toolManifests: ToolManifest[] = [];
    const empty: LoadedModule = { info, manifest: null, toolManifests, hooks };

    const manifestFile = this.resolveFile(author, name, 'module.yaml');
    if (!manifestFile) { info.status = 'no-manifest'; info.loadError = 'module.yaml not found'; return empty; }
    let manifest: ModuleManifest;
    try {
      manifest = validateManifest(parseYaml(fs.readFileSync(manifestFile.file, 'utf8')), name);
    } catch (err) {
      info.status = 'error';
      info.loadError = err instanceof Error ? err.message : 'manifest invalid';
      return empty;
    }
    info.title = manifest.title; info.description = manifest.description;
    info.icon = manifest.icon; info.color = manifest.color;
    info.surfaces = manifest.surfaces; info.seams = manifest.seams;
    info.widgets = manifest.widgets;
    info.instances = manifest.instances;
    info.hasView = manifest.view ? !!this.resolveFile(author, name, manifest.view) : false;
    info.citizenView = manifest.citizenView && this.resolveFile(author, name, manifest.citizenView) ? path.basename(manifest.citizenView) : null;
    info.hasStore = manifest.store ? !!this.resolveFile(author, name, manifest.store) : false;
    info.storeFile = manifest.store ? path.basename(manifest.store).replace(/\.ts$/, '.js') : null;
    const shell: ShellPresentation = { ...manifest.shell, settings: manifest.shell.settings.map((p) => ({ ...p })) };
    if (!manifest.shellExplicit) {
      // Legacy manifests: a routed view is a launcher-visible application.
      shell.application = info.hasView;
      shell.launcher = info.hasView;
    } else if (shell.application && !info.hasView) {
      info.status = 'error';
      info.loadError = `shell.app view not found: ${manifest.view ?? '(missing)'}`;
      info.shell = shell;
      return { info, manifest, toolManifests, hooks };
    }
    for (const pane of shell.settings) {
      if (!this.resolveFile(author, name, pane.view)) {
        info.status = 'error';
        info.loadError = `settings pane "${pane.id}" view not found: ${pane.view}`;
        info.shell = shell;
        return { info, manifest, toolManifests, hooks };
      }
      if (pane.store && !this.resolveFile(author, name, pane.store)) {
        info.status = 'error';
        info.loadError = `settings pane "${pane.id}" store not found: ${pane.store}`;
        info.shell = shell;
        return { info, manifest, toolManifests, hooks };
      }
    }
    info.shell = shell;
    info.contributions = this.listContributions(author, name);

    if (!manifest.server) {
      info.tools = manifest.tools.map((t) => ({ name: t.name, gate: t.gate, reach: t.reach, handled: false }));
      if (manifest.tools.length) info.warnings.push('tools declared but no server half to handle them');
      return { info, manifest, toolManifests, hooks };
    }
    info.hasServer = true;

    // Compile + load the server half through the restricted loader.
    const handlers = new Map<string, (args: Record<string, unknown>, ctx: unknown) => Promise<string>>();
    const storage = makeStorage(path.join(this.opts.dataDir, 'module-data', author, name));
    const broker = {
      moduleId: id,
      storage,
      tools: { handle: (toolName: string, fn: never) => { handlers.set(toolName, fn as never); } },
      hooks: {
        on: (point: HookPoint, fn: never) => {
          const list = hooks.get(point) ?? [];
          list.push({ moduleId: id, fn: fn as never });
          hooks.set(point, list);
          if (!info.hooks.includes(point)) info.hooks.push(point);
        },
      },
      log: (msg: string) => console.log(`[module ${id}] ${msg}`),
    };
    try {
      const entry = await this.compileEntry(author, name, manifest.server, 'server');
      const exportsObj = loadCompiled(entry, new Map()) as { register?: unknown; default?: unknown };
      const dflt = exportsObj.default as { register?: unknown } | unknown;
      const registerFn = typeof exportsObj.register === 'function' ? exportsObj.register
        : typeof dflt === 'function' ? dflt
        : typeof (dflt as { register?: unknown })?.register === 'function' ? (dflt as { register: unknown }).register
        : null;
      if (!registerFn) throw new Error('server half must export register(broker)');
      await (registerFn as (b: unknown) => Promise<void> | void)(broker);
    } catch (err) {
      info.status = 'error';
      info.loadError = err instanceof Error ? err.message : 'server half failed to load';
      return { info, manifest, toolManifests: [], hooks: new Map() };
    }

    // Bind declarations to handlers. A declaration without a handler does
    // not register; a handler without a declaration does not exist; a name
    // that collides with a core tool is refused (core wins, always).
    for (const declared of manifest.tools) {
      const handler = handlers.get(declared.name);
      const handled = !!handler;
      info.tools.push({ name: declared.name, gate: declared.gate, reach: declared.reach, handled });
      if (!handled) { info.warnings.push(`tool ${declared.name} declared but no handler registered`); continue; }
      if (TOOLS.some((t) => t.name === declared.name)) { info.warnings.push(`tool ${declared.name} refused: collides with a core tool`); continue; }
      toolManifests.push({
        name: declared.name,
        description: declared.description,
        parameters: declared.parameters,
        risk: declared.gate,
        timeoutMs: declared.timeoutMs,
        execute: async (args) => handler(args, { storage, log: broker.log }),
      });
    }
    for (const h of handlers.keys()) {
      if (!manifest.tools.some((t) => t.name === h)) info.warnings.push(`handler for undeclared tool ${h} ignored`);
    }
    return { info, manifest, toolManifests, hooks };
  }

  /** Seam contributions: ext/html/<seam>/<file>.html across both roots,
   *  merged per-file (writable shadows image), sorted by path. */
  private listContributions(author: string, name: string): { seam: string; path: string }[] {
    const byRel = new Map<string, { seam: string; path: string }>();
    const contribRoots: string[] = [];
    if (this.opts.imageRoot) contribRoots.push(this.opts.imageRoot);
    if (this.opts.productRoot) contribRoots.push(this.opts.productRoot);
    contribRoots.push(this.opts.writableRoot);
    for (const root of contribRoots) {
      const base = path.join(root, author, name, 'ext', 'html');
      let seams: string[] = [];
      try { seams = fs.readdirSync(base); } catch { continue; }
      for (const seam of seams) {
        let files: string[] = [];
        try { files = fs.readdirSync(path.join(base, seam)); } catch { continue; }
        for (const f of files) {
          if (!f.endsWith('.html')) continue;
          const rel = `ext/html/${seam}/${f}`;
          byRel.set(rel, { seam, path: rel });
        }
      }
    }
    return [...byRel.values()].sort((a, b) => a.path.localeCompare(b.path));
  }

  /** Serve a module's compiled browser file (Phase 2B Step 3, generalized
   *  in Step 7 for panel stores): the manifest store's compile output, a
   *  same-named .ts source compiled as its own entry (a panel store), or
   *  a sibling inside any of the module's store-mode compile outputs.
   *  Everything confined to the module's own compile dirs. */
  async compiledStoreFile(author: string, name: string, file: string): Promise<string | null> {
    const loaded = this.modules.get(`${author}/${name}`);
    if (!loaded?.manifest) return null;
    if (!file.endsWith('.js')) return null;
    const fromEntry = async (entryRel: string): Promise<string | null> => {
      const entryOut = await this.compileEntry(author, name, entryRel, 'store');
      const outDir = path.dirname(entryOut);
      const target = path.resolve(outDir, file);
      if (target !== outDir && !target.startsWith(outDir + path.sep)) return null;
      return fs.existsSync(target) && fs.statSync(target).isFile() ? target : null;
    };
    if (loaded.manifest.store) {
      const hit = await fromEntry(loaded.manifest.store).catch(() => null);
      if (hit) return hit;
    }
    const srcName = file.replace(/\.js$/, '.ts');
    if (srcName !== loaded.manifest.store && this.resolveFile(author, name, srcName)) {
      const hit = await fromEntry(srcName).catch(() => null);
      if (hit) return hit;
    }
    // The ENTRY file itself never falls back: serving an older compile
    // of a module's store silently runs a previous build's code against
    // the current views (the parity campaign's dead-dock root cause,
    // 2026-12-17 — a first-boot compile race fell back to a Step-3-era
    // agent store whose element contract the current citizen view no
    // longer satisfies, leaving a rendered-but-unwired dock). A missing
    // entry is a visible 404, not archaeology.
    if (loaded.info.storeFile && file === loaded.info.storeFile) return null;
    // Sibling of another entry's compile (relative imports of panel
    // stores): newest compile first, never an arbitrary old one.
    const modCache = path.join(this.opts.cacheDir, `${author}__${name}`);
    try {
      const dirs = fs.readdirSync(modCache)
        .filter((d) => d.startsWith('store-'))
        .sort((a, b) => fs.statSync(path.join(modCache, b)).mtimeMs - fs.statSync(path.join(modCache, a)).mtimeMs);
      for (const dir of dirs) {
        const target = path.resolve(modCache, dir, 'out', file);
        if (fs.existsSync(target) && fs.statSync(target).isFile()) return target;
      }
    } catch { /* no cache yet */ }
    return null;
  }

  // ---------------------------------------------------------- compilation

  private compilerPaths(): { tsc: string; dts: string; hostDts: string } {
    // Walk up from this file for the dev-tree candidates — the compiled
    // module sits at different depths in dist/ vs dist-test/src/.
    const upward = (rel: string): string[] => {
      const out: string[] = [];
      let dir = __dirname;
      for (let i = 0; i < 5; i++) { out.push(path.join(dir, rel)); dir = path.dirname(dir); }
      return out;
    };
    const tscCandidates = [
      process.env.CA_TSC,
      '/opt/ca/compiler/typescript/bin/tsc',
      ...upward(path.join('node_modules', 'typescript', 'bin', 'tsc')),
    ].filter(Boolean) as string[];
    const dtsCandidates = [
      process.env.CA_BROKER_DTS,
      '/opt/ca/broker.d.ts',
      ...upward(path.join('module-types', 'ca-broker.d.ts')),
    ].filter(Boolean) as string[];
    const hostDtsCandidates = [
      process.env.CA_HOST_DTS,
      '/opt/ca/host.d.ts',
      ...upward(path.join('module-types', 'ca-host.d.ts')),
    ].filter(Boolean) as string[];
    const tsc = tscCandidates.find((p) => fs.existsSync(p));
    const dts = dtsCandidates.find((p) => fs.existsSync(p));
    const hostDts = hostDtsCandidates.find((p) => fs.existsSync(p));
    if (!tsc) throw new Error('TypeScript compiler not found (CA_TSC)');
    if (!dts) throw new Error('ca:broker type declarations not found (CA_BROKER_DTS)');
    if (!hostDts) throw new Error('ca:host type declarations not found (CA_HOST_DTS)');
    return { tsc, dts, hostDts };
  }

  /** Compile a module entry (and its relative graph) into the cache,
   *  keyed by the content of the module's .ts sources. Two modes: 'server'
   *  (CommonJS for the restricted loader, typed against ca:broker) and
   *  'store' (browser ESM for the window host, typed against ca:host). */
  /* Concurrent requests for the same entry share ONE compile: parallel
   * tsc runs into the same cache dir race each other's staging and can
   * fail or stomp outputs under first-boot load (the parity campaign's
   * dead-dock root cause, 2026-12-17). */
  private compileEntry(author: string, name: string, entryRel: string, mode: 'server' | 'store'): Promise<string> {
    const key = `${author}/${name}/${mode}/${entryRel}`;
    const inFlight = this.entryCompiles.get(key);
    if (inFlight) return inFlight;
    const p = this.compileEntryInner(author, name, entryRel, mode);
    this.entryCompiles.set(key, p);
    void p.then(() => this.entryCompiles.delete(key), () => this.entryCompiles.delete(key));
    return p;
  }

  private async compileEntryInner(author: string, name: string, entryRel: string, mode: 'server' | 'store'): Promise<string> {
    const resolved = this.resolveFile(author, name, entryRel);
    if (!resolved) throw new Error(`${mode} entry not found: ${entryRel}`);
    const moduleDir = path.dirname(resolved.file);
    // Collect the module's TS sources from BOTH roots (per-file shadowing
    // applies to sources too); hash them for the cache key.
    const sources = new Map<string, string>();
    const sourceRoots: string[] = [];
    if (this.opts.imageRoot) sourceRoots.push(this.opts.imageRoot);
    if (this.opts.productRoot) sourceRoots.push(this.opts.productRoot);
    sourceRoots.push(this.opts.writableRoot);
    for (const root of sourceRoots) {
      const dir = path.join(root, author, name);
      let files: string[] = [];
      try { files = fs.readdirSync(dir); } catch { continue; }
      for (const f of files) if (f.endsWith('.ts')) sources.set(f, fs.readFileSync(path.join(dir, f), 'utf8'));
    }
    const { tsc, dts, hostDts } = this.compilerPaths();
    const hash = crypto.createHash('sha256');
    for (const [f, content] of [...sources.entries()].sort()) hash.update(f + '\0' + content + '\0');
    // Host contracts and compiler identity are part of the output key:
    // an image update can change them without changing module source.
    hash.update('host\0' + fs.readFileSync(hostDts));
    hash.update('broker\0' + fs.readFileSync(dts));
    try { hash.update('tsc\0' + fs.readFileSync(path.join(path.dirname(tsc), '..', 'package.json'), 'utf8')); } catch { /* version absent */ }
    const cacheDir = path.join(this.opts.cacheDir, `${author}__${name}`, `${mode}-${hash.digest('hex').slice(0, 16)}`);
    const entryName = path.basename(entryRel).replace(/\.ts$/, '.js');
    const entryOut = path.join(cacheDir, 'out', entryName);
    if (fs.existsSync(entryOut)) return entryOut;

    // Stage the effective sources (writable shadows image) into the cache
    // workdir so tsc sees one coherent folder.
    const stage = path.join(cacheDir, 'src');
    fs.mkdirSync(stage, { recursive: true });
    for (const [f, content] of sources) fs.writeFileSync(path.join(stage, f), content);
    const tsconfig = {
      compilerOptions: {
        module: mode === 'server' ? 'commonjs' : 'esnext', target: 'es2022', moduleResolution: 'node',
        skipLibCheck: true, strict: false, esModuleInterop: true,
        outDir: path.join(cacheDir, 'out'), rootDir: stage,
        paths: mode === 'server' ? { 'ca:broker': [dts] } : { 'ca:host': [hostDts] },
        lib: mode === 'store' ? ['ES2022', 'DOM', 'DOM.Iterable'] : undefined,
      },
      files: [path.join(stage, path.basename(entryRel))],
    };
    fs.writeFileSync(path.join(cacheDir, 'tsconfig.json'), JSON.stringify(tsconfig));
    await new Promise<void>((resolvePromise, reject) => {
      execFile('node', [tsc, '-p', path.join(cacheDir, 'tsconfig.json')], { timeout: 60_000 }, (err, stdout, stderr) => {
        if (!err) return resolvePromise();
        const out = `${stdout}${stderr}`;
        // An unresolvable BARE specifier is the import restriction speaking
        // at compile time (the loader refuses the same specifiers at load):
        // report it in the contract's language, not tsc's.
        const missing = /Cannot find module '([^']+)'/.exec(out)?.[1];
        if (missing && !missing.startsWith('.') && missing !== 'ca:broker' && missing !== 'ca:host') {
          return reject(new Error(`module imports are restricted: '${missing}' is not available to modules (host surface + own files only)`));
        }
        reject(new Error(`${mode} compile failed: ${out.trim().split('\n').slice(0, 3).join(' ')}`));
      });
    });
    if (!fs.existsSync(entryOut)) throw new Error('server compile produced no entry file');
    return entryOut;
  }

  /** Compile a standalone widget source (Phase 3 Step 3): a space's
   *  code widget is a single .ts file, compiled with the same store-mode
   *  settings as module stores (browser ESM, ca:host surface) into the
   *  shared cache, keyed by content hash. */
  async compileWidget(spaceId: string, widgetId: string, sourceFile: string): Promise<string> {
    const content = fs.readFileSync(sourceFile, 'utf8');
    const hash = crypto.createHash('sha256').update(content).digest('hex').slice(0, 16);
    const cacheDir = path.join(this.opts.cacheDir, 'widgets', `${spaceId}__${widgetId}`, `store-${hash}`);
    const entryName = `${widgetId}.js`;
    const entryOut = path.join(cacheDir, 'out', entryName);
    if (fs.existsSync(entryOut)) return entryOut;
    const stage = path.join(cacheDir, 'src');
    fs.mkdirSync(stage, { recursive: true });
    fs.writeFileSync(path.join(stage, `${widgetId}.ts`), content);
    const { tsc, hostDts } = this.compilerPaths();
    const tsconfig = {
      compilerOptions: {
        module: 'esnext', target: 'es2022', moduleResolution: 'node',
        skipLibCheck: true, strict: false, esModuleInterop: true,
        outDir: path.join(cacheDir, 'out'), rootDir: stage,
        paths: { 'ca:host': [hostDts] },
        lib: ['ES2022', 'DOM', 'DOM.Iterable'],
      },
      files: [path.join(stage, `${widgetId}.ts`)],
    };
    fs.writeFileSync(path.join(cacheDir, 'tsconfig.json'), JSON.stringify(tsconfig));
    await new Promise<void>((resolvePromise, reject) => {
      execFile('node', [tsc, '-p', path.join(cacheDir, 'tsconfig.json')], { timeout: 60_000 }, (err, stdout, stderr) => {
        if (!err) return resolvePromise();
        reject(new Error(`widget compile failed: ${`${stdout}${stderr}`.trim().split('\n').slice(0, 3).join(' ')}`));
      });
    });
    if (!fs.existsSync(entryOut)) throw new Error('widget compile produced no entry file');
    return entryOut;
  }

  // ---------------------------------------------------------- hooks

  private hookEntries(point: HookPoint) {
    const all: { moduleId: string; fn: (...args: never[]) => Promise<unknown> }[] = [];
    for (const m of this.modules.values()) all.push(...(m.hooks.get(point) ?? []));
    return all;
  }

  /** Fire prompt hooks; returns appended context strings + trail steps.
   *  Fail-isolated: a throwing hook is recorded and the turn proceeds. */
  async runPromptHooks(point: 'prompt:start' | 'prompt:end', ctx: { sessionId: string; userText: string; model: string }): Promise<{ appended: string[]; steps: TrailStep[] }> {
    const appended: string[] = [];
    const steps: TrailStep[] = [];
    for (const { moduleId, fn } of this.hookEntries(point)) {
      const started = Date.now();
      try {
        const out = await fn(ctx as never);
        const parts = typeof out === 'string' ? [out] : Array.isArray(out) ? out.filter((x): x is string => typeof x === 'string') : [];
        appended.push(...parts);
        steps.push({ kind: 'hook', ts: Date.now(), module: moduleId, hook: point, status: 'ok', durationMs: Date.now() - started, note: parts.length ? `appended ${parts.length} context message(s)` : undefined });
      } catch (err) {
        steps.push({ kind: 'hook', ts: Date.now(), module: moduleId, hook: point, status: `error: ${err instanceof Error ? err.message.split('\n')[0] : 'hook failed'}`, durationMs: Date.now() - started });
      }
    }
    return { appended, steps };
  }

  /** Fire dispatch hooks. dispatch:post may return a string, appended to
   *  the tool result. Same fail-isolation and trail discipline. */
  async runDispatchHooks(point: 'dispatch:pre' | 'dispatch:post', ctx: { tool: string; args: Record<string, unknown>; resultText?: string; status?: string }): Promise<{ appended: string[]; steps: TrailStep[] }> {
    const appended: string[] = [];
    const steps: TrailStep[] = [];
    for (const { moduleId, fn } of this.hookEntries(point)) {
      const started = Date.now();
      try {
        const out = await fn(ctx as never);
        if (point === 'dispatch:post' && typeof out === 'string' && out) appended.push(out);
        steps.push({ kind: 'hook', ts: Date.now(), module: moduleId, hook: point, status: 'ok', durationMs: Date.now() - started, note: point === 'dispatch:post' && out ? 'appended to the tool result' : undefined });
      } catch (err) {
        steps.push({ kind: 'hook', ts: Date.now(), module: moduleId, hook: point, status: `error: ${err instanceof Error ? err.message.split('\n')[0] : 'hook failed'}`, durationMs: Date.now() - started });
      }
    }
    return { appended, steps };
  }
}

// ---------------------------------------------------------- restricted load

/** Load a compiled server entry with a restricted require: 'ca:broker'
 *  resolves to a version marker (the live broker arrives via register()),
 *  relative specifiers load the module's own compiled files through the
 *  same restriction, and EVERYTHING else throws. This is D-2B-10's
 *  enforcement: a server half that imports fs/child_process/etc. fails to
 *  load, and the refusal is the module's recorded load error. */
export function loadCompiled(entryFile: string, cache: Map<string, Record<string, unknown>>): Record<string, unknown> {
  const cached = cache.get(entryFile);
  if (cached) return cached;
  const code = fs.readFileSync(entryFile, 'utf8');
  const mod: { exports: Record<string, unknown> } = { exports: {} };
  cache.set(entryFile, mod.exports);
  const localRequire = (spec: string): unknown => {
    if (spec === 'ca:broker') return Object.freeze({ BROKER_VERSION: 1 });
    if (spec.startsWith('./') || spec.startsWith('../')) {
      let target = path.resolve(path.dirname(entryFile), spec);
      if (!target.endsWith('.js')) target += '.js';
      const root = path.resolve(path.dirname(entryFile));
      const rel = path.relative(path.dirname(entryFile), target);
      if (rel.startsWith('..')) throw new Error(`module imports are restricted: '${spec}' escapes the module's own files`);
      void root;
      return loadCompiled(target, cache);
    }
    throw new Error(`module imports are restricted: '${spec}' is not available to server halves (broker + own files only)`);
  };
  const fn = new Function('module', 'exports', 'require', '__filename', '__dirname', code);
  fn(mod, mod.exports, localRequire, entryFile, path.dirname(entryFile));
  return mod.exports;
}

// ---------------------------------------------------------- active host

let activeHost: ModuleHost | null = null;

export function setActiveHost(host: ModuleHost | null): void { activeHost = host; }
export function getActiveHost(): ModuleHost | null { return activeHost; }

/** Engine-facing hook runners: safe no-ops before a host exists (tests,
 *  harness contexts), the real registry once the server installs one. */
export async function runPromptHooks(point: 'prompt:start' | 'prompt:end', ctx: { sessionId: string; userText: string; model: string }) {
  if (!activeHost) return { appended: [] as string[], steps: [] as TrailStep[] };
  return activeHost.runPromptHooks(point, ctx);
}
export async function runDispatchHooks(point: 'dispatch:pre' | 'dispatch:post', ctx: { tool: string; args: Record<string, unknown>; resultText?: string; status?: string }) {
  if (!activeHost) return { appended: [] as string[], steps: [] as TrailStep[] };
  return activeHost.runDispatchHooks(point, ctx);
}

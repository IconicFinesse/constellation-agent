// Constellation OS Item 6 — non-destructive Presentation & Integration
// editing for private L2 modules. Only presentation booleans in a private
// module's module.yaml may change: shell.app, shell.launcher, and the
// visible/enabled flags of already-declared shell commands. Nothing else —
// source, declarations, tools, widgets, settings panes, commands, or
// private module data — is touched. Shipped `_core` modules are product
// source and go through the gated system_edit path instead.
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

export interface PresentationView {
  id: string;
  title: string;
  app: boolean;
  launcher: boolean;
  editable: true;
  commands: PresentationCommand[];
  note?: string;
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

function viewFromManifest(author: string, name: string, manifest: ModuleManifest): PresentationView {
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
  };
  if (!manifest.shellExplicit) {
    view.note = 'No explicit shell block: presentation is derived from the routed view. Saving writes shell.version: 1 and the selected flags.';
  }
  return view;
}

export function readPresentation(dataDir: string, author: string, name: string): PresentationView {
  const loaded = loadPrivateManifest(dataDir, author, name);
  return viewFromManifest(author, name, loaded.manifest);
}

interface CommandEdit { id: string; visible?: boolean; enabled?: boolean }

interface NormalizedPatch {
  app?: boolean;
  launcher?: boolean;
  commands: CommandEdit[];
}

function normalizePatch(patch: unknown): NormalizedPatch {
  if (!isPlainObject(patch)) throw new PresentationError(400, 'presentation patch must be a JSON object');
  const allowedTop = new Set(['app', 'launcher', 'commands']);
  for (const key of Object.keys(patch)) {
    if (!allowedTop.has(key)) throw new PresentationError(400, `unknown presentation field "${key}" (allowed: app, launcher, commands)`);
  }
  const out: NormalizedPatch = { commands: [] };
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
    throw new PresentationError(400, 'presentation patch has no fields to update (use app, launcher, or commands)');
  }
  return out;
}

export async function updatePresentation(
  dataDir: string,
  author: string,
  name: string,
  patch: unknown,
): Promise<PresentationUpdateResult> {
  const loaded = loadPrivateManifest(dataDir, author, name);
  const normalized = normalizePatch(patch);
  const { raw, manifest, manifestFile, stat } = loaded;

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

  let module: ModuleInfo | null = null;
  if (hostRef) {
    try {
      await hostRef.scan();
    } catch (err) {
      console.error('presentation rescan failed:', err);
    }
    module = hostRef.listModules().find((m) => m.author === author && m.name === name) ?? null;
  }
  return { presentation: viewFromManifest(author, name, candidateManifest), module };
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

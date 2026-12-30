// module_scaffold (0.78.0): stamp the authoring kit's module preset
// into private L2 as a new user module — the first step of
// Brauk's prototype-in-CA workflow, made one gated call. The manifest
// is validated with ModuleHost's own validator BEFORE anything lands
// on disk; the writes ride the versioning path (noteChange per file),
// and the tool's success check is the module's own index entry after
// a rescan: scaffolded means loaded, or the result says why not.
// OS Item 6 adds "What are you making?" presets: application, settings,
// widget, extension, service, composite — each a complete example tree
// under the L1 authoring kit's presets/ directory. When preset is omitted
// the tool answers the question with the six choices and writes nothing;
// the caller must call again with an explicit preset.
import * as fs from 'fs';
import * as path from 'path';
import { parseYaml } from './yaml';
import { validateManifest, type ModuleHost } from './modules';
import { noteChange, flushVersioning } from './versioning';

let hostRef: ModuleHost | null = null;
export function setScaffoldHost(host: ModuleHost | null): void { hostRef = host; }

/** User modules are Brauk's: private L2's one author tree. */
export const SCAFFOLD_AUTHOR = 'brauk';
/** Authoring presets module_scaffold can stamp into private L2. */
export const SCAFFOLD_PRESETS = ['application', 'settings', 'widget', 'extension', 'service', 'composite'] as const;
export type ScaffoldPreset = typeof SCAFFOLD_PRESETS[number];
const MODULE_NAME_RE = /^[a-z][a-z0-9-]*$/;

function titleCase(name: string): string {
  return name.split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

function collectTemplateFiles(dir: string, prefix = ''): string[] {
  const out: string[] = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...collectTemplateFiles(path.join(dir, entry.name), rel));
    else if (entry.isFile()) out.push(rel);
  }
  return out;
}

export async function scaffoldModule(dataDir: string, args: { name?: unknown; title?: unknown; preset?: unknown }): Promise<string> {
  const name = typeof args.name === 'string' ? args.name : '';
  if (!MODULE_NAME_RE.test(name)) throw new Error(`module name invalid: "${name}" (lowercase letters, digits, hyphens; must start with a letter)`);
  const target = path.join(dataDir, 'modules', SCAFFOLD_AUTHOR, name);
  if (fs.existsSync(target)) throw new Error(`module already exists: ${SCAFFOLD_AUTHOR}/${name} — refusing to overwrite`);
  if (args.preset === undefined || args.preset === null) {
    return `What are you making? The name "${name}" is valid, but nothing has been written yet. Choose one of the six presets and call module_scaffold again with the same name and the chosen preset: ${SCAFFOLD_PRESETS.join(', ')}. application scaffolds a routed app with view/store/server and a starter tool; settings scaffolds a Settings-only pane with a shared host.storage note and an internal example view; widget scaffolds a widget-only module with a Desktop widget fragment and panel store; extension scaffolds an extension-only shell command contribution and a reference-notes seam fragment; service scaffolds a server-only module with one safe storage-backed tool; composite scaffolds an app plus Settings pane, widget, menu command, context provider, and safe tool.`;
  }
  const rawPreset = args.preset;
  if (typeof rawPreset !== 'string' || !(SCAFFOLD_PRESETS as readonly string[]).includes(rawPreset)) {
    throw new Error(`unknown preset "${String(rawPreset)}" — choose one of: ${SCAFFOLD_PRESETS.join(', ')}`);
  }
  const preset = rawPreset as ScaffoldPreset;
  const title = typeof args.title === 'string' && args.title.trim() ? args.title.trim() : titleCase(name);
  const kitDir = path.join(dataDir, 'system', 'authoring', 'development');
  let templateDir = path.join(kitDir, 'presets', preset);
  // Legacy fallback keeps older L1 kits (module-template only) working for
  // the explicit application preset.
  if (preset === 'application' && !fs.existsSync(path.join(templateDir, 'module.yaml'))) {
    const legacy = path.join(kitDir, 'module-template');
    if (fs.existsSync(path.join(legacy, 'module.yaml'))) templateDir = legacy;
  }
  if (!fs.existsSync(path.join(templateDir, 'module.yaml'))) {
    throw new Error(`module preset "${preset}" not found in the L1 authoring kit (expected system/authoring/development/presets/${preset}/module.yaml)`);
  }
  const toolName = `${name.replaceAll('-', '_')}_ping`;
  const substitute = (text: string): string => text
    .replaceAll('My Module', title)
    .replaceAll('<Module Name>', title)
    .replaceAll('my_module_ping', toolName)
    .replaceAll('my-module', name);
  // Read + substitute everything first; validate before writing, so a
  // bad scaffold never half-exists in the layer.
  const files = collectTemplateFiles(templateDir);
  const written: { rel: string; content: string }[] = [];
  for (const f of files) {
    written.push({ rel: f, content: substitute(fs.readFileSync(path.join(templateDir, f), 'utf8')) });
  }
  const yamlFile = written.find((w) => w.rel === 'module.yaml');
  if (!yamlFile) throw new Error('module template has no module.yaml');
  validateManifest(parseYaml(yamlFile.content), name); // throws on any contract break
  fs.mkdirSync(target, { recursive: true });
  for (const w of written) {
    const outFile = path.join(target, w.rel);
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, w.content, 'utf8');
    noteChange(dataDir, `modules/${SCAFFOLD_AUTHOR}/${name}/${w.rel}`, 'module scaffolded');
  }
  await flushVersioning();
  let status = 'written (module host unavailable to confirm the load)';
  if (hostRef) {
    await hostRef.scan();
    const info = hostRef.listModules().find((m) => m.author === SCAFFOLD_AUTHOR && m.name === name);
    if (info?.status === 'loaded') status = 'loaded — the module is live';
    else if (info) status = `written but NOT loaded: ${info.status}${info.loadError ? ` — ${info.loadError}` : ''}`;
    else status = 'written but not present in the module index after rescan';
  }
  return `Scaffolded ${SCAFFOLD_AUTHOR}/${name} "${title}" from the ${preset} preset (${written.length} files, versioned as a layer commit). Status: ${status}. Its files live at modules/${SCAFFOLD_AUTHOR}/${name}/ — edit them to make the module yours.`;
}

// module_scaffold (0.78.0): stamp the authoring kit's module template
// into private L2 as a new user module — the first step of
// Brauk's prototype-in-CA workflow, made one gated call. The manifest
// is validated with ModuleHost's own validator BEFORE anything lands
// on disk; the writes ride the versioning path (noteChange per file),
// and the tool's success check is the module's own index entry after
// a rescan: scaffolded means loaded, or the result says why not.
import * as fs from 'fs';
import * as path from 'path';
import { parseYaml } from './yaml';
import { validateManifest, type ModuleHost } from './modules';
import { noteChange, flushVersioning } from './versioning';
import { getL0Root } from './files';

let hostRef: ModuleHost | null = null;
export function setScaffoldHost(host: ModuleHost | null): void { hostRef = host; }

/** User modules are Brauk's: private L2's one author tree. */
export const SCAFFOLD_AUTHOR = 'brauk';
const MODULE_NAME_RE = /^[a-z][a-z0-9-]*$/;

function titleCase(name: string): string {
  return name.split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

export async function scaffoldModule(dataDir: string, args: { name?: unknown; title?: unknown }): Promise<string> {
  const name = typeof args.name === 'string' ? args.name : '';
  if (!MODULE_NAME_RE.test(name)) throw new Error(`module name invalid: "${name}" (lowercase letters, digits, hyphens; must start with a letter)`);
  const title = typeof args.title === 'string' && args.title.trim() ? args.title.trim() : titleCase(name);
  const target = path.join(dataDir, 'modules', SCAFFOLD_AUTHOR, name);
  if (fs.existsSync(target)) throw new Error(`module already exists: ${SCAFFOLD_AUTHOR}/${name} — refusing to overwrite`);
  const templateDir = [
    path.join(dataDir, 'system', 'authoring', 'development', 'module-template'),
    path.join(getL0Root(), 'authoring', 'development', 'module-template'),
  ].find((d) => fs.existsSync(path.join(d, 'module.yaml')));
  if (!templateDir) throw new Error('module template not found in the authoring kit');
  const toolName = `${name.replaceAll('-', '_')}_ping`;
  const substitute = (text: string): string => text
    .replaceAll('My Module', title)
    .replaceAll('<Module Name>', title)
    .replaceAll('my_module_ping', toolName)
    .replaceAll('my-module', name);
  // Read + substitute everything first; validate before writing, so a
  // bad scaffold never half-exists in the layer.
  const files = fs.readdirSync(templateDir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name);
  const written: { rel: string; content: string }[] = [];
  for (const f of files) {
    written.push({ rel: f, content: substitute(fs.readFileSync(path.join(templateDir, f), 'utf8')) });
  }
  const yamlFile = written.find((w) => w.rel === 'module.yaml');
  if (!yamlFile) throw new Error('module template has no module.yaml');
  validateManifest(parseYaml(yamlFile.content), name); // throws on any contract break
  fs.mkdirSync(target, { recursive: true });
  for (const w of written) {
    fs.writeFileSync(path.join(target, w.rel), w.content, 'utf8');
    noteChange(dataDir, `modules/${SCAFFOLD_AUTHOR}/${name}/${w.rel}`, 'module scaffolded');
  }
  await flushVersioning();
  let status = 'written (module host unavailable to confirm the load)';
  if (hostRef) {
    await hostRef.scan();
    const info = hostRef.listModules().find((m) => m.author === SCAFFOLD_AUTHOR && m.name === name);
    if (info?.status === 'loaded') status = 'loaded — its view, store, and tools are live';
    else if (info) status = `written but NOT loaded: ${info.status}${info.loadError ? ` — ${info.loadError}` : ''}`;
    else status = 'written but not present in the module index after rescan';
  }
  return `Scaffolded ${SCAFFOLD_AUTHOR}/${name} "${title}" from the kit template (${written.length} files, versioned as a layer commit). Status: ${status}. Its files live at modules/${SCAFFOLD_AUTHOR}/${name}/ — edit them to make the module yours.`;
}

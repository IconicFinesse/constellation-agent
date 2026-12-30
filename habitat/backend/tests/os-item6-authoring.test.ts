// Constellation OS Item 6 — authoring presets ("What are you making?"),
// scaffold preset selection, and the _core/reference shared-state composite.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parseYaml } from '../src/yaml';
import { ModuleHost, validateManifest } from '../src/modules';
import { scaffoldModule, setScaffoldHost, SCAFFOLD_PRESETS } from '../src/scaffold';

const HABITAT = path.resolve(__dirname, '..', '..', '..');
const PRESETS_SRC = path.join(HABITAT, 'authoring', 'development', 'presets');

function copyDir(src: string, dst: string): void {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDir(from, to);
    else if (entry.isFile()) fs.copyFileSync(from, to);
  }
}

function has(dir: string, rel: string): boolean {
  return fs.existsSync(path.join(dir, rel));
}

test('Item 6 authoring presets: all six validate, scaffold with substitution, and load', async () => {
  assert.deepEqual([...SCAFFOLD_PRESETS], ['application', 'settings', 'widget', 'extension', 'service', 'composite']);

  const l1 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-os6-presets-'));
  const presetsDst = path.join(l1, 'system', 'authoring', 'development', 'presets');
  copyDir(PRESETS_SRC, presetsDst);

  // The repo preset files themselves validate before any substitution.
  for (const preset of SCAFFOLD_PRESETS) {
    const dir = path.join(presetsDst, preset);
    assert.ok(fs.existsSync(path.join(dir, 'module.yaml')), `preset ${preset} has module.yaml`);
    assert.doesNotThrow(() => validateManifest(parseYaml(fs.readFileSync(path.join(dir, 'module.yaml'), 'utf8')), preset));
  }

  const imageRoot = path.join(l1, '.image-modules');
  fs.mkdirSync(imageRoot, { recursive: true });
  const host = new ModuleHost({ imageRoot, writableRoot: path.join(l1, 'modules'), dataDir: l1, cacheDir: path.join(l1, '.module-cache') });
  setScaffoldHost(host);
  try {
    const names: Record<string, string> = {};
    for (const preset of SCAFFOLD_PRESETS) {
      const name = `item6-${preset}`;
      const title = `Item6 ${preset}`;
      names[preset] = name;
      const out = await scaffoldModule(l1, { name, title, preset });
      assert.match(out, new RegExp(`from the ${preset} preset`));
      assert.match(out, /Status: loaded/);

      const dir = path.join(l1, 'modules', 'brauk', name);
      assert.ok(has(dir, 'module.yaml'), `${preset} writes module.yaml`);
      const yaml = fs.readFileSync(path.join(dir, 'module.yaml'), 'utf8');
      assert.doesNotMatch(yaml, /My Module|my-module|my_module_ping/, `${preset} substitutes template tokens`);
      const manifest = validateManifest(parseYaml(yaml), name);
      assert.equal(manifest.title, title);
      const info = host.listModules().find((m) => m.id === `brauk/${name}`);
      assert.equal(info?.status, 'loaded', `${preset} loads through ModuleHost`);
      assert.equal(info?.loadError, null);

      if (preset === 'application') {
        assert.ok(has(dir, 'view.html') && has(dir, 'store.ts') && has(dir, 'server.ts'));
        assert.equal(manifest.view, 'view.html');
        assert.equal(manifest.store, 'store.ts');
        assert.equal(manifest.server, 'server.ts');
        assert.equal(manifest.shell.application, true);
        assert.deepEqual(info?.tools.map((t) => t.name), ['item6_application_ping']);
        assert.equal(info?.tools[0].handled, true);
      }

      if (preset === 'settings') {
        assert.ok(has(dir, 'view.html') && has(dir, 'store.ts'));
        assert.ok(has(dir, 'settings-pane.html') && has(dir, 'settings-pane.ts'));
        assert.equal(manifest.view, 'view.html');
        assert.equal(manifest.shell.application, false);
        assert.equal(manifest.shell.launcher, false);
        assert.equal(manifest.shell.settings.length, 1);
        const pane = manifest.shell.settings[0];
        assert.equal(pane.id, name);
        assert.equal(pane.view, 'settings-pane.html');
        assert.equal(pane.store, 'settings-pane.ts');
        assert.ok(has(dir, pane.view) && has(dir, pane.store!));
        const paneTs = fs.readFileSync(path.join(dir, 'settings-pane.ts'), 'utf8');
        assert.match(paneTs, /settings-note/);
        assert.match(paneTs, /host\.storage\.set/);
        assert.match(fs.readFileSync(path.join(dir, 'store.ts'), 'utf8'), /host\.storage\.get/);
      }

      if (preset === 'widget') {
        assert.equal(has(dir, 'view.html'), false);
        assert.equal(has(dir, 'store.ts'), false);
        assert.ok(has(dir, 'panel.ts'));
        assert.equal(manifest.view, null);
        assert.equal(manifest.store, null);
        assert.equal(manifest.shell.application, false);
        assert.equal(manifest.shell.launcher, false);
        assert.equal(manifest.widgets.length, 1);
        const widget = manifest.widgets[0];
        assert.equal(widget.id, 'card');
        assert.equal(widget.companion, false);
        assert.ok(has(dir, `ext/widgets/${widget.id}.html`));
        assert.deepEqual(widget.config.map((c) => c.key), ['label', 'note']);
        const panel = fs.readFileSync(path.join(dir, 'panel.ts'), 'utf8');
        assert.match(panel, /host\.widget\?\.config/);
        assert.match(panel, /host\.api\.modules\(\)/);
      }

      if (preset === 'extension') {
        assert.equal(has(dir, 'view.html'), false);
        assert.equal(has(dir, 'store.ts'), false);
        assert.equal(manifest.view, null);
        assert.equal(manifest.store, null);
        assert.equal(manifest.seams.length, 0);
        assert.equal(manifest.shell.application, false);
        assert.equal(manifest.shell.launcher, false);
        assert.equal(manifest.shell.commands.length, 1);
        const command = manifest.shell.commands[0];
        assert.equal(command.id, `${name}-docs`);
        assert.equal(command.action.kind, 'route');
        assert.equal(command.action.route, '#/m/_core/documentation');
        assert.ok(has(dir, 'ext/html/reference-notes/note.html'));
        assert.equal(manifest.tools.length, 0);
        assert.ok(info?.contributions.some((c) => c.seam === 'reference-notes' && c.path === 'ext/html/reference-notes/note.html'));
        assert.ok(info?.shell.commands.some((c) => c.id === `${name}-docs` && c.action.route === '#/m/_core/documentation'));
      }

      if (preset === 'service') {
        assert.ok(has(dir, 'server.ts'));
        assert.equal(has(dir, 'view.html'), false);
        assert.equal(has(dir, 'store.ts'), false);
        assert.equal(manifest.view, null);
        assert.equal(manifest.store, null);
        assert.equal(manifest.shell.application, false);
        assert.equal(manifest.shell.launcher, false);
        assert.deepEqual(manifest.tools.map((t) => [t.name, t.gate, t.reach]), [['item6_service_ping', 'safe', 'storage']]);
        assert.deepEqual(info?.tools.map((t) => t.name), ['item6_service_ping']);
        assert.equal(info?.tools[0].handled, true);
        assert.match(fs.readFileSync(path.join(dir, 'server.ts'), 'utf8'), /ctx\.storage\.(read|write)/);
      }

      if (preset === 'composite') {
        assert.ok(has(dir, 'view.html') && has(dir, 'store.ts') && has(dir, 'server.ts'));
        assert.ok(has(dir, 'settings-pane.html') && has(dir, 'settings-pane.ts'));
        assert.ok(has(dir, 'panel.ts') && has(dir, 'ext/widgets/card.html'));
        assert.equal(manifest.shell.settings.length, 1);
        assert.equal(manifest.widgets.length, 1);
        assert.ok(manifest.shell.commands.some((c) => c.id === 'open' && c.action.route === `#/m/brauk/${name}`));
        assert.ok(manifest.shell.commands.some((c) => c.id === 'settings' && c.action.route === `#/m/_core/settings?page=brauk%2F${name}%3A${name}`));
        assert.equal(manifest.shell.menus.length, 1);
        assert.equal(manifest.shell.context.length, 1);
        assert.deepEqual(manifest.shell.context[0].commands, ['open', 'settings']);
        assert.deepEqual(manifest.tools.map((t) => [t.name, t.gate, t.reach]), [['item6_composite_ping', 'safe', 'storage']]);
        assert.equal(info?.tools[0].handled, true);
        const store = fs.readFileSync(path.join(dir, 'store.ts'), 'utf8');
        const pane = fs.readFileSync(path.join(dir, 'settings-pane.ts'), 'utf8');
        const panel = fs.readFileSync(path.join(dir, 'panel.ts'), 'utf8');
        for (const [label, src] of [['app', store], ['pane', pane], ['widget', panel]] as const) {
          assert.match(src, /settings-note/, `${label} uses the shared KV key`);
          assert.match(src, /moduleStorage\('pings'\)/, `${label} reads pings through the storage door`);
        }
        assert.match(store, /host\.storage\.get/);
        assert.match(pane, /host\.storage\.set/);
        assert.match(panel, /host\.widget\?\.config/);
        assert.match(fs.readFileSync(path.join(dir, 'server.ts'), 'utf8'), /ctx\.storage\.write\('pings'/);
        assert.equal(manifest.shell.menus[0].id, name);
        assert.equal(manifest.shell.context[0].id, name);
        assert.match(store, new RegExp(`publishContext\\('${name}'`));
      }
    }

    // Unknown preset is rejected with the six choices listed; nothing written.
    await assert.rejects(
      () => scaffoldModule(l1, { name: 'item6-bad', preset: 'shell' }),
      /unknown preset.*application, settings, widget, extension, service, composite/,
    );
    assert.equal(fs.existsSync(path.join(l1, 'modules', 'brauk', 'item6-bad')), false);

    // Duplicate module is refused.
    await assert.rejects(() => scaffoldModule(l1, { name: names.application, preset: 'application' }), /already exists/);

    // Omitted or null preset asks "What are you making?" and writes nothing.
    for (const omitted of [{ name: 'item6-ask' }, { name: 'item6-ask-null', preset: null }]) {
      const asked = await scaffoldModule(l1, omitted);
      assert.match(asked, /^What are you making\?/);
      for (const preset of SCAFFOLD_PRESETS) {
        assert.match(asked, new RegExp(`\\b${preset}\\b`), `question lists ${preset}`);
      }
      assert.match(asked, /call module_scaffold again/i);
      assert.match(asked, /preset/);
      assert.equal(fs.existsSync(path.join(l1, 'modules', 'brauk', String(omitted.name))), false);
    }

    // Preset application still scaffolds when passed explicitly.
    const defaulted = await scaffoldModule(l1, { name: 'item6-default', preset: 'application' });
    assert.match(defaulted, /from the application preset/);
    assert.match(defaulted, /Status: loaded/);
  } finally {
    setScaffoldHost(null);
  }
});

test('Item 6 reference composite: manifest validates and app/settings/widget share state', () => {
  const dir = path.join(HABITAT, 'modules', '_core', 'reference');
  const manifest = validateManifest(parseYaml(fs.readFileSync(path.join(dir, 'module.yaml'), 'utf8')), 'reference');
  assert.equal(manifest.shell.application, true);
  assert.equal(manifest.shell.launcher, true);
  assert.equal(manifest.shell.settings[0].id, 'reference');
  assert.equal(manifest.widgets[0].id, 'reference');
  assert.equal(manifest.shell.context[0].id, 'reference');
  assert.deepEqual(manifest.shell.context[0].commands, ['open', 'settings']);
  assert.ok(manifest.tools.some((t) => t.name === 'reference_ping' && t.gate === 'safe' && t.reach === 'storage'));

  const view = fs.readFileSync(path.join(dir, 'view.html'), 'utf8');
  for (const id of ['ref-line', 'ref-note', 'ref-pings', 'ref-refresh']) {
    assert.match(view, new RegExp(`id="${id}"`), `app view has #${id}`);
  }
  assert.match(view, /x-extension seam="reference-notes"/);

  const store = fs.readFileSync(path.join(dir, 'store.ts'), 'utf8');
  assert.match(store, /settings-note/);
  assert.match(store, /host\.storage\.get<string>\(NOTE_KEY\)/);
  assert.match(store, /host\.api\.moduleStorage\('pings'\)/);
  assert.match(store, /host\.shell\.publishContext\('reference'/);
  assert.match(store, /host\.shell\.clearContext\('reference'\)/);

  const paneTs = fs.readFileSync(path.join(dir, 'settings-pane.ts'), 'utf8');
  const paneHtml = fs.readFileSync(path.join(dir, 'settings-pane.html'), 'utf8');
  assert.match(paneTs, /const NOTE_KEY = 'settings-note'/);
  assert.match(paneTs, /host\.storage\.set\(NOTE_KEY/);
  assert.match(paneTs, /host\.storage\.get<string>\(NOTE_KEY\)/);
  assert.match(paneTs, /host\.api\.moduleStorage\('pings'\)/);
  for (const id of ['reference-settings-note', 'reference-settings-save', 'reference-settings-status', 'reference-settings-pings']) {
    assert.match(paneHtml, new RegExp(`id="${id}"`), `settings pane has #${id}`);
  }

  const panel = fs.readFileSync(path.join(dir, 'panel.ts'), 'utf8');
  const widget = fs.readFileSync(path.join(dir, 'ext', 'widgets', 'reference.html'), 'utf8');
  assert.match(panel, /host\.widget\?\.config/);
  assert.match(panel, /settings-note/);
  assert.match(panel, /host\.storage\.get<string>\(NOTE_KEY\)/);
  assert.match(panel, /host\.api\.moduleStorage\('pings'\)/);
  assert.match(widget, /data-panel-store="panel\.ts"/);
  for (const cls of ['ref-panel-title', 'ref-panel-note', 'ref-panel-shared-note', 'ref-panel-pings', 'ref-panel-line']) {
    assert.match(widget, new RegExp(cls), `widget fragment has .${cls}`);
  }
});

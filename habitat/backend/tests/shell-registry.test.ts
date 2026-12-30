// Constellation OS shell registry — Item 1.
// Backend contract: versioned shell presentation metadata, legacy app
// inference, strict validation, Settings pane declarations and compiled
// pane stores, plus the generated-menu source invariants.
import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { AddressInfo } from 'net';
import { parseYaml } from '../src/yaml';
import { ModuleHost, validateManifest } from '../src/modules';
import { createServer } from '../src/server';

const HABITAT = path.resolve(__dirname, '..', '..', '..');

function writeModule(root: string, author: string, name: string, files: Record<string, string>): void {
  const dir = path.join(root, author, name);
  fs.mkdirSync(dir, { recursive: true });
  for (const [f, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), content);
  }
}

function fixtureRoots() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-shell-'));
  const imageRoot = path.join(base, 'image-modules');
  const l2 = path.join(base, 'l2');
  const writableRoot = path.join(l2, 'modules');
  fs.mkdirSync(imageRoot, { recursive: true });
  fs.mkdirSync(writableRoot, { recursive: true });
  const host = new ModuleHost({ imageRoot, writableRoot, dataDir: l2, cacheDir: path.join(l2, '.module-cache') });
  return { base, l2, writableRoot, host };
}

const PANE_STORE = `export function createStore() { return { mount() {} }; }\n`;

test('shell manifest v1: legacy views infer apps; explicit presentation overrides; strict errors are clear', () => {
  const legacyApp = validateManifest({ title: 'Legacy', view: 'view.html' }, 'legacy');
  assert.equal(legacyApp.shellExplicit, false);
  assert.deepEqual(legacyApp.shell, {
    version: 1, application: true, launcher: true, settings: [], commands: [], menus: [], status: [], context: [],
  });
  assert.equal(legacyApp.shell.application, true);

  const toolOnly = validateManifest({ title: 'Tools', server: 'server.ts' }, 'tools');
  assert.equal(toolOnly.shell.application, false);
  assert.equal(toolOnly.shell.launcher, false);

  const internal = validateManifest({ title: 'Internal', view: 'view.html', shell: { version: 1, app: false } }, 'internal');
  assert.equal(internal.shellExplicit, true);
  assert.equal(internal.shell.application, false);
  assert.equal(internal.shell.launcher, false);

  const hiddenApp = validateManifest({ title: 'Hidden', view: 'view.html', shell: { version: 1, app: true, launcher: false } }, 'hidden');
  assert.equal(hiddenApp.shell.application, true);
  assert.equal(hiddenApp.shell.launcher, false);

  const pane = validateManifest({
    title: 'Pane', shell: {
      version: 1, app: false, settings: [{
        id: 'prefs', title: 'Preferences', description: 'P', icon: 'tune', order: 20,
        view: 'settings-pane.html', store: 'settings-pane.ts',
      }],
    },
  }, 'pane');
  assert.equal(pane.shell.application, false);
  assert.equal(pane.shell.settings.length, 1);
  assert.deepEqual(pane.shell.settings[0], {
    id: 'prefs', title: 'Preferences', description: 'P', icon: 'tune', order: 20,
    view: 'settings-pane.html', store: 'settings-pane.ts', category: 'Modules', keywords: [],
  });

  const declared = validateManifest({
    title: 'Commands', view: 'view.html', shell: {
      version: 1, app: true,
      commands: [
        { id: 'open-settings', title: 'Settings', order: 5, keywords: ['prefs'], action: { kind: 'route', route: '#/m/_core/settings' } },
        { id: 'about', title: 'About', visible: false, action: { kind: 'system', system: 'about' } },
        { id: 'ping', title: 'Ping', enabled: false, action: { kind: 'event', event: 'demo.ping' } },
      ],
      menus: [{ id: 'main', title: 'Main', commands: ['open-settings', 'about'] }],
      status: [
        { id: 'health', title: 'Health', command: 'open-settings' },
        { id: 'quiet', title: 'Quiet', visible: false },
      ],
    },
  }, 'commands');
  assert.equal(declared.shell.commands.length, 3);
  assert.equal(declared.shell.commands[0].category, 'General');
  assert.equal(declared.shell.commands[0].shortcut, '');
  assert.deepEqual(declared.shell.commands[0].keywords, ['prefs']);
  assert.equal(declared.shell.commands[1].visible, false);
  assert.equal(declared.shell.commands[2].enabled, false);
  assert.deepEqual(declared.shell.menus[0].commands, ['open-settings', 'about']);
  assert.equal(declared.shell.status[0].command, 'open-settings');
  assert.equal(declared.shell.status[1].command, null);
  assert.equal(declared.shell.status[1].visible, false);

  assert.throws(() => validateManifest({ shell: { version: 1, app: false, commands: [{ id: 'x', title: 'X', action: { kind: 'route', route: '#/x', extra: 1 } }] } }, 'm'), /action: unsupported field "extra"/);
  assert.throws(() => validateManifest({ shell: { version: 1, app: false, commands: [{ id: 'x', title: 'X', action: { kind: 'route', route: 'https://evil' } }] } }, 'm'), /safe "#\/" hash route/);
  assert.throws(() => validateManifest({ shell: { version: 1, app: false, commands: [{ id: 'x', title: 'X', action: { kind: 'system', system: 'wipe' } }] } }, 'm'), /system must be about or sign-out/);
  assert.throws(() => validateManifest({ shell: { version: 1, app: false, commands: [{ id: 'x', title: 'X', action: { kind: 'event', event: 'Not Valid' } }] } }, 'm'), /namespaced event/);
  assert.throws(() => validateManifest({ shell: { version: 1, app: false, menus: [{ id: 'm', title: 'M', commands: ['missing'] }] } }, 'm'), /unknown command "missing"/);
  assert.throws(() => validateManifest({ shell: { version: 1, app: false, status: [{ id: 's', title: 'S', command: 'missing' }] } }, 'm'), /unknown command "missing"/);
  assert.throws(() => validateManifest({ shell: { version: 1, app: false, commands: [{ id: 'x', title: 'X', extra: 1, action: { kind: 'system', system: 'about' } }] } }, 'm'), /unsupported field "extra"/);
  assert.throws(() => validateManifest({ shell: { version: 1, app: false, settings: [{ id: 'x', title: 'X', view: 'x.html', category: '' }] } }, 'm'), /category must be a non-empty string/);

  const parsed = validateManifest(parseYaml(`title: Parsed
view: view.html
shell:
  version: 1
  app: true
  settings:
    - id: prefs
      title: Preferences
      description: Stored pane
      order: 30
      view: settings-pane.html
      store: settings-pane.ts
`), 'parsed');
  assert.equal(parsed.shell.settings[0].id, 'prefs');
  assert.equal(parsed.shell.settings[0].order, 30);

  assert.throws(() => validateManifest({ shell: { version: 2 } }, 'm'), /shell.version must be 1/);
  assert.throws(() => validateManifest({ shell: { version: 1, extra: true } }, 'm'), /unsupported field "extra"/);
  assert.throws(() => validateManifest({ shell: { version: 1, app: true } }, 'm'), /shell\.app requires a view/);
  assert.throws(() => validateManifest({ view: 'view.html', shell: { version: 1, app: false, launcher: true } }, 'm'), /shell\.launcher requires shell\.app/);
  assert.throws(() => validateManifest({ shell: { version: 1, app: false, settings: [{ id: 'Bad Id', title: 'X', view: 'x.html' }] } }, 'm'), /id invalid/);
  assert.throws(() => validateManifest({ shell: { version: 1, app: false, settings: [{ id: 'x', title: 'X', view: 'x.html' }, { id: 'x', title: 'Y', view: 'y.html' }] } }, 'm'), /id duplicated/);
  assert.throws(() => validateManifest({ shell: { version: 1, app: false, settings: [{ id: 'x', title: 'X', order: 1.5, view: 'x.html' }] } }, 'm'), /order must be an integer/);
  assert.throws(() => validateManifest({ shell: { version: 1, app: false, settings: [{ id: 'x', title: 'X', view: '../secret.html' }] } }, 'm'), /safe root-level/);
  assert.throws(() => validateManifest({ shell: { version: 1, app: false, settings: [{ id: 'x', title: 'X', view: 'sub/pane.html' }] } }, 'm'), /safe root-level/);
  assert.throws(() => validateManifest({ shell: { version: 1, app: false, settings: [{ id: 'x', title: 'X', view: 'pane.html', store: '../pane.ts' }] } }, 'm'), /safe root-level/);
});

test('shell host metadata: inference, internal Settings-only views, explicit declarations, missing files', async () => {
  const { writableRoot, host } = fixtureRoots();
  writeModule(writableRoot, 'probe', 'legacy', {
    'module.yaml': 'title: Legacy App\nview: view.html\n',
    'view.html': '<p>hello</p>',
  });
  writeModule(writableRoot, 'probe', 'internal', {
    'module.yaml': `title: Internal Settings
view: internal.html
shell:
  version: 1
  app: false
  settings:
    - id: prefs
      title: Preferences
      view: settings-pane.html
      store: settings-pane.ts
`,
    'internal.html': '<p>not an app</p>',
    'settings-pane.html': '<p>pane</p>',
    'settings-pane.ts': PANE_STORE,
  });
  writeModule(writableRoot, 'probe', 'missing-view', {
    'module.yaml': 'title: Missing View\nview: view.html\nshell:\n  version: 1\n  app: true\n',
  });
  writeModule(writableRoot, 'probe', 'missing-pane-view', {
    'module.yaml': 'title: Missing Pane\nshell:\n  version: 1\n  app: false\n  settings:\n    - id: prefs\n      title: P\n      view: pane.html\n',
  });
  writeModule(writableRoot, 'probe', 'missing-pane-store', {
    'module.yaml': 'title: Missing Store\nshell:\n  version: 1\n  app: false\n  settings:\n    - id: prefs\n      title: P\n      view: pane.html\n      store: pane.ts\n',
    'pane.html': '<p>pane</p>',
  });

  const infos = await host.scan();
  const byId = new Map(infos.map((i) => [i.id, i]));
  assert.equal(byId.get('probe/legacy')?.status, 'loaded');
  assert.deepEqual(byId.get('probe/legacy')?.shell, {
    version: 1, application: true, launcher: true, settings: [], commands: [], menus: [], status: [], context: [],
  });

  const internal = byId.get('probe/internal');
  assert.equal(internal?.status, 'loaded');
  assert.equal(internal?.shell.application, false);
  assert.equal(internal?.shell.launcher, false);
  assert.deepEqual(internal?.shell.settings.map((p) => p.id), ['prefs']);

  const missingView = byId.get('probe/missing-view');
  assert.equal(missingView?.status, 'error');
  assert.match(missingView?.loadError ?? '', /shell\.app view not found/);

  const missingPaneView = byId.get('probe/missing-pane-view');
  assert.equal(missingPaneView?.status, 'error');
  assert.match(missingPaneView?.loadError ?? '', /settings pane "prefs" view not found/);

  const missingPaneStore = byId.get('probe/missing-pane-store');
  assert.equal(missingPaneStore?.status, 'error');
  assert.match(missingPaneStore?.loadError ?? '', /settings pane "prefs" store not found/);
});

test('shell pane store compiles as its own browser entry', async () => {
  const { writableRoot, host } = fixtureRoots();
  writeModule(writableRoot, 'probe', 'paned', {
    'module.yaml': `title: Paned
view: view.html
store: store.ts
shell:
  version: 1
  app: true
  settings:
    - id: prefs
      title: Preferences
      view: settings-pane.html
      store: settings-pane.ts
`,
    'view.html': '<p>app</p>',
    'store.ts': `export function createStore() { return { mount() {} }; }\n`,
    'settings-pane.html': '<p>pane</p>',
    'settings-pane.ts': `export function createStore() { return { mount(el: HTMLElement) { el.setAttribute('data-pane-store', 'ok'); } }; }\n`,
  });
  await host.scan();
  const compiled = await host.compiledStoreFile('probe', 'paned', 'settings-pane.js');
  assert.ok(compiled, 'pane store compiled');
  const js = fs.readFileSync(compiled!, 'utf8');
  assert.match(js, /export function createStore/);
  assert.match(js, /data-pane-store/);
  assert.equal(await host.compiledStoreFile('probe', 'paned', 'missing.js'), null);
});

test('GET /api/modules returns validated shell presentation metadata', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-shell-api-'));
  writeModule(path.join(dataDir, 'modules'), 'brauk', 'webapp', {
    'module.yaml': `title: Web App
description: API metadata probe
view: view.html
shell:
  version: 1
  app: true
  launcher: true
  settings:
    - id: prefs
      title: Preferences
      description: Probe pane
      icon: tune
      order: 15
      view: settings-pane.html
      store: settings-pane.ts
`,
    'view.html': '<p>app</p>',
    'settings-pane.html': '<p>pane</p>',
    'settings-pane.ts': PANE_STORE,
  });
  const server = createServer(dataDir);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
  try {
    const setup = await fetch(`${base}/api/auth/setup`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'shell-proof-pw' }),
    });
    const { token } = (await setup.json()) as { token: string };
    const res = await fetch(`${base}/api/modules`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { modules: { id: string; shell: { version: number; application: boolean; launcher: boolean; settings: { id: string; order: number; view: string; store: string | null }[] } }[] };
    const webapp = body.modules.find((m) => m.id === 'brauk/webapp');
    assert.ok(webapp, 'module listed');
    assert.equal(webapp!.shell.version, 1);
    assert.equal(webapp!.shell.application, true);
    assert.equal(webapp!.shell.launcher, true);
    assert.deepEqual(webapp!.shell.settings.map((p) => [p.id, p.order, p.view, p.store]), [['prefs', 15, 'settings-pane.html', 'settings-pane.ts']]);
  } finally {
    server.close();
    server.closeAllConnections?.();
  }
});

test('shipped _core modules declare shell explicitly; no core app anchors remain; template and reference demonstrate the contract', () => {
  const coreRoot = path.join(HABITAT, 'modules', '_core');
  const dirs = fs.readdirSync(coreRoot, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  assert.ok(dirs.length >= 17, 'core modules present');
  assert.ok(!dirs.includes('menu'), 'hard-coded menu module retired');
  assert.ok(dirs.includes('dock'), 'Dock module present');
  for (const name of dirs) {
    const manifestFile = path.join(coreRoot, name, 'module.yaml');
    const manifest = validateManifest(parseYaml(fs.readFileSync(manifestFile, 'utf8')), name);
    assert.equal(manifest.shellExplicit, true, `${name} declares shell explicitly`);
  }
  for (const name of dirs) {
    const seamDir = path.join(coreRoot, name, 'ext', 'html', 'frame-menu');
    if (!fs.existsSync(seamDir)) continue;
    assert.deepEqual(fs.readdirSync(seamDir).filter((f) => f.endsWith('.html')), [], `${name} has no hard-coded frame-menu app anchor`);
  }

  const dashboard = validateManifest(parseYaml(fs.readFileSync(path.join(coreRoot, 'dashboard', 'module.yaml'), 'utf8')), 'dashboard');
  assert.equal(dashboard.shell.application, true);
  assert.equal(dashboard.shell.launcher, false, 'protected home stays out of the Applications list');

  const reference = validateManifest(parseYaml(fs.readFileSync(path.join(coreRoot, 'reference', 'module.yaml'), 'utf8')), 'reference');
  assert.equal(reference.shell.application, true);
  assert.equal(reference.shell.launcher, true);
  assert.equal(reference.shell.settings[0].id, 'reference');
  assert.ok(fs.existsSync(path.join(coreRoot, 'reference', reference.shell.settings[0].view)));
  assert.ok(fs.existsSync(path.join(coreRoot, 'reference', reference.shell.settings[0].store!)));

  const template = validateManifest(parseYaml(fs.readFileSync(path.join(HABITAT, 'authoring', 'development', 'module-template', 'module.yaml'), 'utf8')), 'template');
  assert.equal(template.shellExplicit, true);
  assert.equal(template.shell.application, true);
  assert.equal(template.shell.launcher, true);

  const topbarStore = fs.readFileSync(path.join(coreRoot, 'topbar', 'store.ts'), 'utf8');
  const topbarHtml = fs.readFileSync(path.join(coreRoot, 'topbar', 'ext', 'html', 'shell-bar', 'topbar.html'), 'utf8');
  assert.match(topbarStore, /host\.shell\.listApps\(\)/);
  assert.match(topbarStore, /host\.shell\.openApp\(/);
  assert.match(topbarStore, /host\.shell\.onActiveApp\(/);
  assert.match(topbarStore, /host\.shell\.listMenus\(\)/);
  assert.match(topbarStore, /host\.shell\.listActiveMenus\(\)/);
  assert.match(topbarStore, /host\.shell\.listStatus\(\)/);
  assert.match(topbarStore, /host\.shell\.publishStatus\(/);
  assert.match(topbarStore, /host\.shell\.runCommand\(/);
  assert.match(topbarHtml, /topbar-apps-toggle/);
  assert.match(topbarHtml, /topbar-constellation-toggle/);
  assert.match(topbarHtml, /role="menu"/);
  assert.doesNotMatch(topbarHtml, /topbar-logout|Sign out<\/button>/i, 'old hardwired logout button retired');

  const dockManifest = validateManifest(parseYaml(fs.readFileSync(path.join(coreRoot, 'dock', 'module.yaml'), 'utf8')), 'dock');
  assert.equal(dockManifest.shell.application, false);
  const dockStore = fs.readFileSync(path.join(coreRoot, 'dock', 'store.ts'), 'utf8');
  assert.match(dockStore, /host\.shell\.listApps\(\)/);
  assert.match(dockStore, /host\.shell\.listCommands\(\)/);
  assert.match(dockStore, /host\.shell\.listSettings\(\)/);
  assert.match(dockStore, /host\.shell\.onActiveApp\(/);
  assert.match(dockStore, /version: 2/);
  assert.match(dockStore, /unsupported or newer schema/);
  assert.match(dockStore, /DEFAULT_DOCK_PINS/);
  assert.match(dockStore, /os-dock-more-toggle/);

  const settingsManifest = validateManifest(parseYaml(fs.readFileSync(path.join(coreRoot, 'settings', 'module.yaml'), 'utf8')), 'settings');
  assert.deepEqual(settingsManifest.shell.settings.map((p) => p.id), ['profile', 'identity-soul', 'identity-user', 'password', 'provider', 'engine']);
  for (const pane of settingsManifest.shell.settings) {
    assert.ok(pane.category && pane.category !== 'Modules', `${pane.id} declares a real category`);
    assert.ok(fs.existsSync(path.join(coreRoot, 'settings', pane.view)), `${pane.id} view exists`);
    assert.ok(pane.store && fs.existsSync(path.join(coreRoot, 'settings', pane.store)), `${pane.id} store exists`);
  }

  const settingsView = fs.readFileSync(path.join(coreRoot, 'settings', 'view.html'), 'utf8');
  const settingsStore = fs.readFileSync(path.join(coreRoot, 'settings', 'store.ts'), 'utf8');
  assert.match(settingsView, /data-role="settings-nav"/);
  assert.match(settingsView, /data-role="settings-pane"/);
  assert.match(settingsView, /settings-search-input/);
  assert.match(settingsStore, /host\.shell\.mountSettingsPane\(/);
  assert.match(settingsStore, /host\.shell\.listSettings\(\)/);

  const citizen = fs.readFileSync(path.join(coreRoot, 'agent', 'citizen.ts'), 'utf8');
  assert.match(citizen, /host\.shell\.chrome\(\)/);
  assert.doesNotMatch(citizen, /querySelector\(['"]\.menu-bar/, 'citizen uses shell chrome, not bar DOM lookup');
  const spacesHeader = fs.readFileSync(path.join(coreRoot, 'spaces', 'header.ts'), 'utf8');
  assert.match(spacesHeader, /host\.shell\.setSpaceOpen\(/);
  assert.doesNotMatch(spacesHeader, /closest\(['"]\.menu-bar/, 'Spaces uses shell space state, not bar DOM lookup');
  assert.match(fs.readFileSync(path.join(coreRoot, 'documentation', 'docs', 'module-contract.md'), 'utf8'), /versioned OS presentation contract/);
});

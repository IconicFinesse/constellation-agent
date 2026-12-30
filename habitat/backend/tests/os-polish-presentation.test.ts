// Constellation OS polish (scope B) — Presentation & Integration capability
// reporting and non-destructive add actions for private L2 modules:
// GET capability/addable shape, all four add actions through the versioned
// commit + rescan path, preservation of existing files and private data,
// overwrite/shipped/bad-shape refusals, and the command-without-view refusal.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { AddressInfo } from 'node:net';
import { parseYaml } from '../src/yaml';
import { ModuleHost, validateManifest } from '../src/modules';
import { createServer } from '../src/server';
import { noteChange, flushVersioning, readVersionLogDetailed } from '../src/versioning';

const HARBOR_MANIFEST = `# Harbor fixture manifest — comments exercise the parser
title: Harbor
description: A private module with rich presentation metadata.
icon: "wave"
color: "#59f0a8"
view: view.html
store: store.ts
surfaces:
  - main
seams:
  - harbor-footer
instances: multi
config:
  density: comfortable
  grid:
    columns: 3
    labels: ["north: east", "south"]
  flags:
    - "a: b"
shell:
  version: 1
  app: true
  launcher: true
`;

const SIMPLE_SHELL_MANIFEST = `title: Basic
description: A basic private fixture.
view: view.html
store: store.ts
shell:
  version: 1
  app: true
  launcher: true
`;

function snapshotTree(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string, rel: string): void => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, childRel);
      else if (entry.isFile()) out[childRel] = fs.readFileSync(full).toString('base64');
    }
  };
  walk(root, '');
  return out;
}

function seedHarbor(dataDir: string): string {
  const modDir = path.join(dataDir, 'modules', 'brauk', 'harbor');
  fs.mkdirSync(path.join(modDir, 'ext', 'html', 'harbor-footer'), { recursive: true });
  fs.writeFileSync(path.join(modDir, 'module.yaml'), HARBOR_MANIFEST);
  fs.writeFileSync(path.join(modDir, 'view.html'), '<section class="harbor">Harbor</section>\n');
  fs.writeFileSync(path.join(modDir, 'store.ts'), 'export function createStore() { return { mount() {} }; }\n');
  fs.writeFileSync(path.join(modDir, 'style.css'), '.harbor { color: #59f0a8; }\n');
  fs.writeFileSync(path.join(modDir, 'data.json'), '{"tiles":["north","south"]}\n');
  fs.writeFileSync(path.join(modDir, 'AGENTS.md'), '# Harbor — fixture notes\n');
  fs.writeFileSync(path.join(modDir, 'ext', 'html', 'harbor-footer', 'note.html'), '<p>footer</p>\n');
  const priv = path.join(dataDir, 'module-data', 'brauk', 'harbor');
  fs.mkdirSync(path.join(priv, 'kv'), { recursive: true });
  fs.writeFileSync(path.join(priv, 'notes.txt'), 'private harbor notes — never touched\n');
  fs.writeFileSync(path.join(priv, 'kv', 'theme.json'), '{"mode":"dark"}\n');
  return modDir;
}

async function startServer(dataDir: string): Promise<{ server: ReturnType<typeof createServer>; base: string; headers: Record<string, string> }> {
  const server = createServer(dataDir);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
  const setup = await fetch(`${base}/api/auth/setup`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'os-polish-pw' }),
  });
  const { token } = (await setup.json()) as { token: string };
  return { server, base, headers: { authorization: `Bearer ${token}` } };
}

function closeServer(server: ReturnType<typeof createServer>): void {
  server.close();
  server.closeAllConnections?.();
}

test('Item 6 polish presentation GET: capability and addable shape for a private module', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-os6p-shape-'));
  seedHarbor(dataDir);
  noteChange(dataDir, 'modules/brauk/harbor', 'test seed');
  await flushVersioning();
  const { server, base, headers } = await startServer(dataDir);
  try {
    const res = await fetch(`${base}/api/admin/modules/brauk/harbor/presentation`, { headers });
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      ok: boolean; id: string; title: string; app: boolean; launcher: boolean; editable: boolean;
      commands: { id: string; title: string; visible: boolean; enabled: boolean }[];
      capabilities: Record<string, unknown>;
      addable: Record<string, { available: boolean; reason: string | null }>;
      addableActions: string[];
    };
    assert.equal(body.ok, true);
    assert.equal(body.id, 'brauk/harbor');
    assert.equal(body.title, 'Harbor');
    assert.equal(body.app, true);
    assert.equal(body.launcher, true);
    assert.equal(body.editable, true);
    assert.deepEqual(body.commands, []);
    assert.deepEqual(body.capabilities, {
      app: true,
      launcher: true,
      settings: false,
      widgets: false,
      commands: false,
      context: false,
      service: false,
      settingsPanes: [],
      widgetsDeclared: [],
      commandsDeclared: [],
      contextProviders: [],
      tools: [],
      hasView: true,
      hasServer: false,
    });
    assert.deepEqual(body.addable, {
      'settings-pane': { available: true, reason: null },
      widget: { available: true, reason: null },
      command: { available: true, reason: null },
      background: { available: true, reason: null },
    });
    assert.deepEqual(body.addableActions, ['settings-pane', 'widget', 'command', 'background']);
  } finally {
    closeServer(server);
  }
});

test('Item 6 polish presentation add actions: settings-pane, widget, command and background are non-destructive and versioned', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-os6p-add-'));
  const modDir = seedHarbor(dataDir);
  const privDir = path.join(dataDir, 'module-data', 'brauk', 'harbor');
  noteChange(dataDir, 'modules/brauk/harbor', 'test seed');
  await flushVersioning();

  const originalRaw = parseYaml(HARBOR_MANIFEST) as Record<string, unknown>;
  const beforeFiles = snapshotTree(modDir);
  const beforePrivate = snapshotTree(privDir);
  const { server, base, headers } = await startServer(dataDir);
  const url = `${base}/api/admin/modules/brauk/harbor/presentation`;
  const post = (body: unknown) => fetch(url, {
    method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const getPresentation = async () => {
    const res = await fetch(url, { headers });
    assert.equal(res.status, 200);
    return (await res.json()) as {
      ok: boolean; app: boolean; launcher: boolean; loaded: boolean;
      commands: { id: string; title: string; visible: boolean; enabled: boolean }[];
      capabilities: Record<string, unknown>;
      addable: Record<string, { available: boolean; reason: string | null }>;
      addableActions: string[];
      module: {
        id: string; status: string; loadError: string | null; hasView: boolean; hasServer: boolean;
        tools: { name: string; handled: boolean; gate: string; reach: string }[];
        widgets: { id: string; title: string; spans: number[]; multiple: boolean; config: { key: string }[] }[];
        shell: {
          application: boolean; launcher: boolean;
          settings: { id: string; view: string; store: string | null }[];
          commands: { id: string; title: string; action: { kind: string; route?: string } }[];
          menus: { id: string; title: string; commands: string[] }[];
        };
      };
    };
  };

  try {
    // ---- settings-pane -------------------------------------------------
    const settingsRes = await post({ add: 'settings-pane' });
    assert.equal(settingsRes.status, 200);
    const settingsBody = (await settingsRes.json()) as Awaited<ReturnType<typeof getPresentation>>;
    assert.equal(settingsBody.ok, true);
    assert.equal(settingsBody.loaded, true);
    assert.equal(settingsBody.module.status, 'loaded');
    assert.equal(settingsBody.module.loadError, null);
    assert.equal(settingsBody.capabilities.settings, true);
    assert.deepEqual(settingsBody.capabilities.settingsPanes, ['harbor']);
    assert.equal(settingsBody.addable['settings-pane'].available, false);
    assert.match(settingsBody.addable['settings-pane'].reason ?? '', /already declared/);
    assert.equal(settingsBody.module.shell.settings.length, 1);
    assert.equal(settingsBody.module.shell.settings[0].view, 'settings-pane.html');
    assert.equal(settingsBody.module.shell.settings[0].store, 'settings-pane.ts');

    const paneHtml = fs.readFileSync(path.join(modDir, 'settings-pane.html'), 'utf8');
    const paneTs = fs.readFileSync(path.join(modDir, 'settings-pane.ts'), 'utf8');
    assert.match(paneHtml, /Harbor/);
    assert.match(paneHtml, /harbor-settings-note/);
    assert.match(paneHtml, /harbor-settings-save/);
    assert.match(paneTs, /harbor-settings-note/);
    assert.match(paneTs, /host\.storage\.set/);
    assert.match(paneTs, /host\.storage\.get/);
    assert.match(paneTs, /createStore\(host: ModuleHostApi\)/);
    assert.equal(fs.readFileSync(path.join(modDir, 'module.yaml'), 'utf8').includes('comments exercise'), false);

    const afterSettings = parseYaml(fs.readFileSync(path.join(modDir, 'module.yaml'), 'utf8')) as Record<string, unknown>;
    const expectedSettings = JSON.parse(JSON.stringify(originalRaw)) as Record<string, unknown>;
    const expectedSettingsShell = expectedSettings.shell as Record<string, unknown>;
    expectedSettingsShell.settings = [{
      id: 'harbor',
      title: 'Harbor settings',
      description: 'Save a shared note for Harbor',
      icon: 'tune',
      category: 'Modules',
      order: 50,
      keywords: ['harbor', 'settings'],
      view: 'settings-pane.html',
      store: 'settings-pane.ts',
    }];
    assert.deepEqual(afterSettings, expectedSettings, 'settings add preserves every original manifest field');
    validateManifest(afterSettings, 'harbor');

    let afterFiles = snapshotTree(modDir);
    for (const rel of Object.keys(beforeFiles)) {
      if (rel === 'module.yaml') continue;
      assert.equal(afterFiles[rel], beforeFiles[rel], `${rel} stays byte-identical after settings add`);
    }
    assert.deepEqual(snapshotTree(privDir), beforePrivate, 'private module data is untouched by settings add');
    await flushVersioning();
    let entries = await readVersionLogDetailed(dataDir, 20, 'private');
    let commit = entries.find((entry) => entry.subject.includes('module presentation added settings-pane'));
    assert.ok(commit, 'settings add is a versioned private commit');
    assert.deepEqual(
      [...(commit?.files ?? [])].sort((a, b) => a.path.localeCompare(b.path)),
      [
        { status: 'M', path: 'modules/brauk/harbor/module.yaml' },
        { status: 'A', path: 'modules/brauk/harbor/settings-pane.html' },
        { status: 'A', path: 'modules/brauk/harbor/settings-pane.ts' },
      ],
    );

    // ---- widget --------------------------------------------------------
    const afterSettingsFiles = snapshotTree(modDir);
    const widgetRes = await post({ add: 'widget' });
    assert.equal(widgetRes.status, 200);
    const widgetBody = (await widgetRes.json()) as Awaited<ReturnType<typeof getPresentation>>;
    assert.equal(widgetBody.ok, true);
    assert.equal(widgetBody.loaded, true);
    assert.equal(widgetBody.module.status, 'loaded');
    assert.equal(widgetBody.module.loadError, null);
    assert.equal(widgetBody.capabilities.widgets, true);
    assert.deepEqual(widgetBody.capabilities.widgetsDeclared, ['card']);
    assert.equal(widgetBody.addable.widget.available, false);
    assert.match(widgetBody.addable.widget.reason ?? '', /already declared/);
    assert.equal(widgetBody.module.widgets.length, 1);
    assert.equal(widgetBody.module.widgets[0].id, 'card');
    assert.deepEqual(widgetBody.module.widgets[0].spans, [1, 2]);
    assert.equal(widgetBody.module.widgets[0].multiple, true);
    assert.deepEqual(widgetBody.module.widgets[0].config.map((field) => field.key), ['label', 'note']);

    const cardHtml = fs.readFileSync(path.join(modDir, 'ext', 'widgets', 'card.html'), 'utf8');
    const panelTs = fs.readFileSync(path.join(modDir, 'panel.ts'), 'utf8');
    assert.match(cardHtml, /Harbor/);
    assert.match(cardHtml, /data-panel-store="panel\.ts"/);
    assert.match(panelTs, /host\.widget\?\.config/);
    assert.match(panelTs, /host\.api\.modules\(\)/);
    assert.match(panelTs, /Harbor/);

    const afterWidget = parseYaml(fs.readFileSync(path.join(modDir, 'module.yaml'), 'utf8')) as Record<string, unknown>;
    const expectedWidget = JSON.parse(JSON.stringify(expectedSettings)) as Record<string, unknown>;
    (expectedWidget.widgets as unknown[]) = [{
      id: 'card',
      title: 'Harbor',
      description: 'A configurable widget offered by Harbor.',
      icon: 'wave',
      spans: [1, 2],
      multiple: true,
      config: [
        { key: 'label', label: 'Label', type: 'text', default: 'Harbor', placeholder: 'Widget heading', description: 'Shown as the widget heading.' },
        { key: 'note', label: 'Note', type: 'textarea', default: 'A quick note from Harbor.', placeholder: 'Your note', description: 'Shown beneath the heading.' },
      ],
    }];
    assert.deepEqual(afterWidget, expectedWidget, 'widget add preserves every existing manifest field and declaration');
    validateManifest(afterWidget, 'harbor');
    afterFiles = snapshotTree(modDir);
    for (const rel of Object.keys(afterSettingsFiles)) {
      if (rel === 'module.yaml') continue;
      assert.equal(afterFiles[rel], afterSettingsFiles[rel], `${rel} stays byte-identical after widget add`);
    }
    assert.deepEqual(snapshotTree(privDir), beforePrivate, 'private module data is untouched by widget add');
    await flushVersioning();
    entries = await readVersionLogDetailed(dataDir, 20, 'private');
    commit = entries.find((entry) => entry.subject.includes('module presentation added widget'));
    assert.ok(commit, 'widget add is a versioned private commit');
    assert.deepEqual(
      [...(commit?.files ?? [])].sort((a, b) => a.path.localeCompare(b.path)),
      [
        { status: 'A', path: 'modules/brauk/harbor/ext/widgets/card.html' },
        { status: 'M', path: 'modules/brauk/harbor/module.yaml' },
        { status: 'A', path: 'modules/brauk/harbor/panel.ts' },
      ],
    );

    // ---- command + active-app menu ------------------------------------
    const afterWidgetFiles = snapshotTree(modDir);
    const commandRes = await post({ add: 'command' });
    assert.equal(commandRes.status, 200);
    const commandBody = (await commandRes.json()) as Awaited<ReturnType<typeof getPresentation>>;
    assert.equal(commandBody.ok, true);
    assert.equal(commandBody.loaded, true);
    assert.equal(commandBody.module.status, 'loaded');
    assert.equal(commandBody.module.loadError, null);
    assert.equal(commandBody.capabilities.commands, true);
    assert.deepEqual(commandBody.capabilities.commandsDeclared, ['open']);
    assert.equal(commandBody.addable.command.available, false);
    assert.match(commandBody.addable.command.reason ?? '', /command "open"/);
    assert.deepEqual(commandBody.commands.map((c) => [c.id, c.title, c.visible, c.enabled]), [['open', 'Open Harbor', true, true]]);
    assert.deepEqual(commandBody.module.shell.commands.map((c) => [c.id, c.title]), [['open', 'Open Harbor']]);
    assert.deepEqual(commandBody.module.shell.commands[0].action, { kind: 'route', route: '#/m/brauk/harbor' });
    assert.deepEqual(commandBody.module.shell.menus, [{ id: 'app', title: 'Harbor', order: 10, commands: ['open'] }]);

    const afterCommand = parseYaml(fs.readFileSync(path.join(modDir, 'module.yaml'), 'utf8')) as Record<string, unknown>;
    const expectedCommand = JSON.parse(JSON.stringify(expectedWidget)) as Record<string, unknown>;
    const expectedCommandShell = expectedCommand.shell as Record<string, unknown>;
    expectedCommandShell.commands = [{
      id: 'open',
      title: 'Open Harbor',
      description: 'Open the Harbor app',
      icon: 'open_in_new',
      category: 'Harbor',
      order: 10,
      keywords: ['harbor'],
      action: { kind: 'route', route: '#/m/brauk/harbor' },
    }];
    expectedCommandShell.menus = [{ id: 'app', title: 'Harbor', order: 10, commands: ['open'] }];
    assert.deepEqual(afterCommand, expectedCommand, 'command add preserves every existing manifest field and declaration');
    validateManifest(afterCommand, 'harbor');
    afterFiles = snapshotTree(modDir);
    assert.deepEqual(Object.keys(afterFiles).sort(), Object.keys(afterWidgetFiles).sort(), 'command add writes no files');
    for (const rel of Object.keys(afterWidgetFiles)) {
      if (rel === 'module.yaml') continue;
      assert.equal(afterFiles[rel], afterWidgetFiles[rel], `${rel} stays byte-identical after command add`);
    }
    await flushVersioning();
    entries = await readVersionLogDetailed(dataDir, 20, 'private');
    commit = entries.find((entry) => entry.subject.includes('module presentation added command'));
    assert.ok(commit, 'command add is a versioned private commit');
    assert.deepEqual(commit?.files, [{ status: 'M', path: 'modules/brauk/harbor/module.yaml' }]);

    // ---- background server + starter tool -----------------------------
    const afterCommandFiles = snapshotTree(modDir);
    const backgroundRes = await post({ add: 'background' });
    assert.equal(backgroundRes.status, 200);
    const backgroundBody = (await backgroundRes.json()) as Awaited<ReturnType<typeof getPresentation>>;
    assert.equal(backgroundBody.ok, true);
    assert.equal(backgroundBody.loaded, true);
    assert.equal(backgroundBody.module.status, 'loaded');
    assert.equal(backgroundBody.module.loadError, null);
    assert.equal(backgroundBody.module.hasServer, true);
    assert.equal(backgroundBody.capabilities.service, true);
    assert.equal(backgroundBody.capabilities.hasServer, true);
    assert.deepEqual(backgroundBody.capabilities.tools, ['harbor_ping']);
    assert.equal(backgroundBody.addable.background.available, false);
    assert.match(backgroundBody.addable.background.reason ?? '', /server half already declared/);
    assert.deepEqual(
      backgroundBody.module.tools.map((t) => [t.name, t.handled, t.gate, t.reach]),
      [['harbor_ping', true, 'safe', 'storage']],
    );

    const serverTs = fs.readFileSync(path.join(modDir, 'server.ts'), 'utf8');
    assert.match(serverTs, /broker\.tools\.handle\("harbor_ping"/);
    assert.match(serverTs, /ctx\.storage\.read\('pings'\)/);
    assert.match(serverTs, /ctx\.storage\.write\('pings'/);
    assert.match(serverTs, /import type \{ ModuleBroker \} from 'ca:broker'/);

    const afterBackground = parseYaml(fs.readFileSync(path.join(modDir, 'module.yaml'), 'utf8')) as Record<string, unknown>;
    const expectedBackground = JSON.parse(JSON.stringify(expectedCommand)) as Record<string, unknown>;
    expectedBackground.server = 'server.ts';
    expectedBackground.tools = [{
      name: 'harbor_ping',
      description: 'Answer with a stored counter for Harbor',
      reach: 'storage',
      gate: 'safe',
      parameters: { type: 'object', properties: {} },
    }];
    assert.deepEqual(afterBackground, expectedBackground, 'background add preserves every existing manifest field and declaration');
    validateManifest(afterBackground, 'harbor');

    afterFiles = snapshotTree(modDir);
    for (const rel of Object.keys(afterCommandFiles)) {
      if (rel === 'module.yaml') continue;
      assert.equal(afterFiles[rel], afterCommandFiles[rel], `${rel} stays byte-identical after background add`);
    }
    assert.ok(afterFiles['server.ts'], 'server.ts was added');
    for (const rel of Object.keys(beforeFiles)) {
      if (rel === 'module.yaml') continue;
      assert.equal(afterFiles[rel], beforeFiles[rel], `original ${rel} stays byte-identical after all adds`);
    }
    assert.deepEqual(snapshotTree(privDir), beforePrivate, 'private module data is untouched by every add');
    await flushVersioning();
    entries = await readVersionLogDetailed(dataDir, 20, 'private');
    commit = entries.find((entry) => entry.subject.includes('module presentation added background'));
    assert.ok(commit, 'background add is a versioned private commit');
    assert.deepEqual(
      [...(commit?.files ?? [])].sort((a, b) => a.path.localeCompare(b.path)),
      [
        { status: 'M', path: 'modules/brauk/harbor/module.yaml' },
        { status: 'A', path: 'modules/brauk/harbor/server.ts' },
      ],
    );

    // The generated files must compile and load through a real ModuleHost.
    const host = new ModuleHost({
      writableRoot: path.join(dataDir, 'modules'),
      dataDir,
      cacheDir: path.join(dataDir, '.module-cache-validate'),
    });
    const infos = await host.scan();
    const harbor = infos.find((info) => info.id === 'brauk/harbor');
    assert.equal(harbor?.status, 'loaded');
    assert.equal(harbor?.loadError, null);
    await host.validateAll();
    await flushVersioning();
  } finally {
    closeServer(server);
  }
});

test('Item 6 polish presentation background add: unique tool name avoids existing declarations', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-os6p-unique-'));
  const modDir = path.join(dataDir, 'modules', 'brauk', 'collide');
  fs.mkdirSync(modDir, { recursive: true });
  fs.writeFileSync(path.join(modDir, 'module.yaml'), [
    'title: Collide',
    'description: Already declares collide_ping.',
    'tools:',
    '  - name: collide_ping',
    '    description: Existing tool',
    '    reach: storage',
    '    gate: safe',
    '',
  ].join('\n'));
  noteChange(dataDir, 'modules/brauk/collide', 'test seed');
  await flushVersioning();
  const { server, base, headers } = await startServer(dataDir);
  try {
    const res = await fetch(`${base}/api/admin/modules/brauk/collide/presentation`, {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ add: 'background' }),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      capabilities: { tools: string[] };
      module: { status: string; tools: { name: string; handled: boolean }[] };
    };
    assert.deepEqual(body.capabilities.tools, ['collide_ping', 'collide_ping_2']);
    assert.equal(body.module.status, 'loaded');
    assert.deepEqual(
      body.module.tools.map((t) => [t.name, t.handled]),
      [['collide_ping', false], ['collide_ping_2', true]],
    );
    assert.match(fs.readFileSync(path.join(modDir, 'server.ts'), 'utf8'), /broker\.tools\.handle\("collide_ping_2"/);
    const raw = parseYaml(fs.readFileSync(path.join(modDir, 'module.yaml'), 'utf8')) as Record<string, unknown>;
    assert.deepEqual((raw.tools as { name: string }[]).map((t) => t.name), ['collide_ping', 'collide_ping_2']);
    validateManifest(raw, 'collide');
  } finally {
    closeServer(server);
  }
});

test('Item 6 polish presentation refusals: overwrite, missing view, shipped and bad add shapes', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-os6p-refuse-'));

  // A module that already declares every capability (and has the files).
  const declaredDir = path.join(dataDir, 'modules', 'brauk', 'declared');
  fs.mkdirSync(path.join(declaredDir, 'ext', 'widgets'), { recursive: true });
  const declaredManifest = [
    'title: Declared',
    'view: view.html',
    'shell:',
    '  version: 1',
    '  settings:',
    '    - id: declared',
    '      title: Declared settings',
    '      view: settings-pane.html',
    '      store: settings-pane.ts',
    '  commands:',
    '    - id: open',
    '      title: Open Declared',
    '      action:',
    '        kind: route',
    '        route: "#/m/brauk/declared"',
    '  menus:',
    '    - id: app',
    '      title: Declared',
    '      commands: ["open"]',
    'widgets:',
    '  - id: card',
    '    title: Declared',
    '    spans: [1]',
    'server: server.ts',
    'tools:',
    '  - name: declared_ping',
    '    description: Ping',
    '    reach: storage',
    '    gate: safe',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(declaredDir, 'module.yaml'), declaredManifest);
  fs.writeFileSync(path.join(declaredDir, 'view.html'), '<p>declared</p>\n');
  fs.writeFileSync(path.join(declaredDir, 'settings-pane.html'), '<p>declared pane</p>\n');
  fs.writeFileSync(path.join(declaredDir, 'settings-pane.ts'), 'export function createStore() { return { mount() {} }; }\n');
  fs.writeFileSync(path.join(declaredDir, 'ext', 'widgets', 'card.html'), '<div>card</div>\n');
  fs.writeFileSync(path.join(declaredDir, 'panel.ts'), 'export function createStore() { return { mount() {} }; }\n');
  fs.writeFileSync(path.join(declaredDir, 'server.ts'), 'export function register(): void {}\n');

  // A module with no declarations but pre-existing target files.
  const filesDir = path.join(dataDir, 'modules', 'brauk', 'files');
  fs.mkdirSync(path.join(filesDir, 'ext', 'widgets'), { recursive: true });
  fs.writeFileSync(path.join(filesDir, 'module.yaml'), SIMPLE_SHELL_MANIFEST.replace('Basic', 'Files'));
  fs.writeFileSync(path.join(filesDir, 'view.html'), '<p>files</p>\n');
  fs.writeFileSync(path.join(filesDir, 'store.ts'), 'export function createStore() { return { mount() {} }; }\n');
  const sentinels: Record<string, string> = {
    'settings-pane.html': 'KEEP settings html\n',
    'settings-pane.ts': 'KEEP settings ts\n',
    'ext/widgets/card.html': 'KEEP card html\n',
    'panel.ts': 'KEEP panel ts\n',
    'server.ts': 'KEEP server ts\n',
  };
  for (const [rel, content] of Object.entries(sentinels)) fs.writeFileSync(path.join(filesDir, rel), content);

  // A module without a view and one whose declared view file is missing.
  const noviewDir = path.join(dataDir, 'modules', 'brauk', 'noview');
  fs.mkdirSync(noviewDir, { recursive: true });
  fs.writeFileSync(path.join(noviewDir, 'module.yaml'), 'title: No View\ndescription: Tool only.\n');
  const ghostDir = path.join(dataDir, 'modules', 'brauk', 'ghostview');
  fs.mkdirSync(ghostDir, { recursive: true });
  fs.writeFileSync(path.join(ghostDir, 'module.yaml'), 'title: Ghost View\nview: missing.html\n');

  const basicDir = path.join(dataDir, 'modules', 'brauk', 'basic');
  fs.mkdirSync(basicDir, { recursive: true });
  fs.writeFileSync(path.join(basicDir, 'module.yaml'), SIMPLE_SHELL_MANIFEST);
  fs.writeFileSync(path.join(basicDir, 'view.html'), '<p>basic</p>\n');
  fs.writeFileSync(path.join(basicDir, 'store.ts'), 'export function createStore() { return { mount() {} }; }\n');

  const declaredBefore = snapshotTree(declaredDir);
  const filesBefore = snapshotTree(filesDir);
  const noviewBefore = snapshotTree(noviewDir);
  const ghostBefore = snapshotTree(ghostDir);
  const basicBefore = snapshotTree(basicDir);

  const { server, base, headers } = await startServer(dataDir);
  const post = (p: string, body: unknown) => fetch(`${base}${p}`, {
    method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  try {
    // Overwrite/conflict refusals on declared capabilities.
    for (const action of ['settings-pane', 'widget', 'command', 'background'] as const) {
      const res = await post('/api/admin/modules/brauk/declared/presentation', { add: action });
      assert.equal(res.status, 409, `declared ${action} refuses with 409`);
      const body = (await res.json()) as { ok: boolean; error: string };
      assert.equal(body.ok, false);
      assert.match(body.error, /cannot add/, action);
      assert.deepEqual(snapshotTree(declaredDir), declaredBefore, `declared ${action} refusal writes nothing`);
    }

    // Existing target files block settings-pane, widget, and background.
    const fileCases: { action: string; pattern: RegExp }[] = [
      { action: 'settings-pane', pattern: /settings-pane\.(html|ts) already exists/ },
      { action: 'widget', pattern: /(ext\/widgets\/card\.html|panel\.ts) already exists/ },
      { action: 'background', pattern: /server\.ts already exists/ },
    ];
    for (const c of fileCases) {
      const res = await post('/api/admin/modules/brauk/files/presentation', { add: c.action });
      assert.equal(res.status, 409, `file-conflict ${c.action} refuses with 409`);
      const body = (await res.json()) as { error: string };
      assert.match(body.error, c.pattern, c.action);
      assert.deepEqual(snapshotTree(filesDir), filesBefore, `file-conflict ${c.action} leaves existing files and manifest untouched`);
    }

    // Command requires a view, and requires the view file to exist.
    const noviewGet = await fetch(`${base}/api/admin/modules/brauk/noview/presentation`, { headers });
    const noviewBody = (await noviewGet.json()) as {
      capabilities: { hasView: boolean };
      addable: { command: { available: boolean; reason: string | null } };
      addableActions: string[];
    };
    assert.equal(noviewBody.capabilities.hasView, false);
    assert.equal(noviewBody.addable.command.available, false);
    assert.match(noviewBody.addable.command.reason ?? '', /no view/);
    assert.equal(noviewBody.addableActions.includes('command'), false);
    const noviewRes = await post('/api/admin/modules/brauk/noview/presentation', { add: 'command' });
    assert.equal(noviewRes.status, 400);
    assert.match(((await noviewRes.json()) as { error: string }).error, /brauk\/noview has no view/);
    assert.deepEqual(snapshotTree(noviewDir), noviewBefore, 'command-without-view writes nothing');

    const ghostRes = await post('/api/admin/modules/brauk/ghostview/presentation', { add: 'command' });
    assert.equal(ghostRes.status, 400);
    assert.match(((await ghostRes.json()) as { error: string }).error, /view file "missing\.html" was not found/);
    assert.deepEqual(snapshotTree(ghostDir), ghostBefore, 'missing-view refusal writes nothing');

    // Shipped _core stays read-only for add actions.
    for (const method of ['GET', 'POST'] as const) {
      const res = await fetch(`${base}/api/admin/modules/_core/admin/presentation`, {
        method, headers: { ...headers, ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) },
        ...(method === 'POST' ? { body: JSON.stringify({ add: 'widget' }) } : {}),
      });
      assert.equal(res.status, 403, `${method} shipped add is a 403`);
      assert.match(((await res.json()) as { error: string }).error, /system_edit/);
    }

    // Unknown, non-string, and combined add shapes are clean 400s.
    const badCases: { body: unknown; pattern: RegExp }[] = [
      { body: { add: 'bogus' }, pattern: /unknown add action "bogus"/ },
      { body: { add: 123 }, pattern: /add must be one of/ },
      { body: { add: null }, pattern: /add must be one of/ },
      { body: { add: ['widget'] }, pattern: /add must be one of/ },
      { body: { add: 'widget', app: true }, pattern: /add cannot be combined with other presentation fields \(app\)/ },
      { body: { add: 'settings-pane', commands: { open: { visible: false } } }, pattern: /add cannot be combined with other presentation fields \(commands\)/ },
    ];
    for (const c of badCases) {
      const res = await post('/api/admin/modules/brauk/basic/presentation', c.body);
      assert.equal(res.status, 400, `${JSON.stringify(c.body)} is a 400`);
      const body = (await res.json()) as { ok: boolean; error: string };
      assert.equal(body.ok, false);
      assert.match(body.error, c.pattern);
      assert.deepEqual(snapshotTree(basicDir), basicBefore, `bad add shape ${JSON.stringify(c.body)} leaves files untouched`);
    }
  } finally {
    closeServer(server);
  }
});

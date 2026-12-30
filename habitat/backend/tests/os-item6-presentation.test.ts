// Constellation OS Item 6 — non-destructive Presentation & Integration
// editing for private L2 modules: presentation GET/POST routes, atomic
// manifest rewrite preserving every other field and file, version commit,
// rescan, validation refusals, and the YAML serializer round-trip.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { AddressInfo } from 'node:net';
import { parseYaml } from '../src/yaml';
import { validateManifest } from '../src/modules';
import { createServer } from '../src/server';
import { noteChange, flushVersioning, readVersionLogDetailed } from '../src/versioning';
import {
  readPresentation, updatePresentation, PresentationError, serializeYaml,
} from '../src/presentation';

const RICH_MANIFEST = `# Atlas fixture manifest — comments exercise the parser
title: Atlas
description: A private module with rich presentation metadata.
icon: "map"
color: "#59f0a8"
view: view.html
store: store.ts
surfaces:
  - main
seams:
  - atlas-footer
instances: multi
config:
  density: comfortable
  grid:
    columns: 4
    labels: ["north: east", "south"]
  flags:
    - "a: b"
tools:
  - name: atlas_ping
    description: Ping the atlas fixture
    reach: storage
    gate: safe
    timeoutMs: 15000
    parameters: {"type":"object","properties":{"q":{"type":"string","description":"query: optional"}},"required":[]}
widgets:
  - id: atlas-board
    title: Atlas Board
    description: Board widget
    icon: grid_view
    spans: [1, 2]
    multiple: true
    companion: false
    config:
      - key: heading
        label: Heading
        type: text
        default: "Atlas"
      - key: refresh
        label: Refresh every
        type: number
        default: 30
      - key: show_legend
        label: Show legend
        type: toggle
        default: true
      - key: mode
        label: Mode
        type: select
        options: ["map", "list"]
        default: "map"
shell:
  version: 1
  settings:
    - id: preferences
      title: Preferences
      description: Atlas settings pane
      icon: "tune"
      category: Modules
      order: 50
      keywords: ["atlas", "prefs: quick"]
      view: settings.html
  commands:
    - id: open
      title: Open Atlas
      description: Open the atlas view
      icon: open_in_new
      category: General
      order: 10
      keywords: ["atlas"]
      action:
        kind: route
        route: "#/m/brauk/atlas"
    - id: settings
      title: Atlas Settings
      description: Open settings
      icon: settings
      category: General
      order: 20
      action:
        kind: route
        route: "#/m/_core/settings"
  menus:
    - id: main
      title: Atlas
      order: 10
      commands: ["open", "settings"]
  status:
    - id: health
      title: Health
      description: Atlas health
      icon: monitor_heart
      order: 10
      visible: false
      command: open
  context:
    - id: atlas
      title: Atlas app
      description: Concise atlas summary
      commands: ["open"]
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

async function startServer(dataDir: string): Promise<{ server: ReturnType<typeof createServer>; base: string; headers: Record<string, string> }> {
  const server = createServer(dataDir);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
  const setup = await fetch(`${base}/api/auth/setup`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'item6-proof-pw' }),
  });
  const { token } = (await setup.json()) as { token: string };
  return { server, base, headers: { authorization: `Bearer ${token}` } };
}

test('Item 6 presentation API: defaults, toggle save, preservation, versioning and rescan', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-os6-'));
  const modDir = path.join(dataDir, 'modules', 'brauk', 'atlas');
  fs.mkdirSync(path.join(modDir, 'ext', 'widgets'), { recursive: true });
  fs.writeFileSync(path.join(modDir, 'module.yaml'), RICH_MANIFEST);
  fs.writeFileSync(path.join(modDir, 'view.html'), '<section class="atlas">Atlas</section>\n');
  fs.writeFileSync(path.join(modDir, 'settings.html'), '<section class="atlas-settings">Preferences</section>\n');
  fs.writeFileSync(path.join(modDir, 'store.ts'), 'export function createStore() { return { mount() {} }; }\n');
  fs.writeFileSync(path.join(modDir, 'style.css'), '.atlas { color: #59f0a8; }\n');
  fs.writeFileSync(path.join(modDir, 'data.json'), '{"tiles":["north","south"]}\n');
  fs.writeFileSync(path.join(modDir, 'AGENTS.md'), '# Atlas — fixture notes\n');
  fs.writeFileSync(path.join(modDir, 'ext', 'widgets', 'board.html'), '<div class="atlas-board"></div>\n');
  const dataDirPrivate = path.join(dataDir, 'module-data', 'brauk', 'atlas');
  fs.mkdirSync(path.join(dataDirPrivate, 'kv'), { recursive: true });
  fs.writeFileSync(path.join(dataDirPrivate, 'notes.txt'), 'private atlas notes — never touched\n');
  fs.writeFileSync(path.join(dataDirPrivate, 'kv', 'theme.json'), '{"mode":"dark"}\n');

  noteChange(dataDir, 'modules/brauk/atlas', 'test seed');
  await flushVersioning();

  const beforeFiles = snapshotTree(modDir);
  const beforePrivate = snapshotTree(dataDirPrivate);
  const originalRaw = parseYaml(RICH_MANIFEST);
  const { server, base, headers } = await startServer(dataDir);
  const url = `${base}/api/admin/modules/brauk/atlas/presentation`;
  try {
    const first = await fetch(url, { headers });
    assert.equal(first.status, 200);
    const firstBody = (await first.json()) as {
      ok: boolean; id: string; title: string; app: boolean; launcher: boolean; editable: boolean;
      commands: { id: string; title: string; visible: boolean; enabled: boolean }[]; note?: string;
    };
    assert.equal(firstBody.ok, true);
    assert.equal(firstBody.id, 'brauk/atlas');
    assert.equal(firstBody.title, 'Atlas');
    assert.equal(firstBody.app, true, 'shell.app defaults from the routed view');
    assert.equal(firstBody.launcher, true, 'shell.launcher defaults from app');
    assert.equal(firstBody.editable, true);
    assert.equal(firstBody.note, undefined);
    assert.deepEqual(firstBody.commands, [
      { id: 'open', title: 'Open Atlas', visible: true, enabled: true },
      { id: 'settings', title: 'Atlas Settings', visible: true, enabled: true },
    ]);

    const patched = await fetch(url, {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ app: false, launcher: false, commands: { open: { visible: false }, settings: { enabled: false } } }),
    });
    assert.equal(patched.status, 200);
    const patchedBody = (await patched.json()) as {
      ok: boolean; app: boolean; launcher: boolean; loaded: boolean;
      commands: { id: string; visible: boolean; enabled: boolean }[];
      module: { id: string; status: string; loadError: string | null; shell: { application: boolean; launcher: boolean; commands: { id: string; visible: boolean; enabled: boolean }[] } };
    };
    assert.equal(patchedBody.ok, true);
    assert.equal(patchedBody.app, false);
    assert.equal(patchedBody.launcher, false);
    assert.deepEqual(patchedBody.commands.map((c) => [c.id, c.visible, c.enabled]), [
      ['open', false, true],
      ['settings', true, false],
    ]);
    assert.equal(patchedBody.loaded, true);
    assert.equal(patchedBody.module.id, 'brauk/atlas');
    assert.equal(patchedBody.module.status, 'loaded');
    assert.equal(patchedBody.module.loadError, null);
    assert.equal(patchedBody.module.shell.application, false);
    assert.equal(patchedBody.module.shell.launcher, false);
    assert.deepEqual(patchedBody.module.shell.commands.map((c) => [c.id, c.visible, c.enabled]), [
      ['open', false, true],
      ['settings', true, false],
    ]);

    const expected = JSON.parse(JSON.stringify(originalRaw)) as Record<string, unknown>;
    const expectedShell = expected.shell as Record<string, unknown>;
    expectedShell.app = false;
    expectedShell.launcher = false;
    const expectedCommands = expectedShell.commands as Record<string, unknown>[];
    (expectedCommands.find((c) => c.id === 'open') as Record<string, unknown>).visible = false;
    (expectedCommands.find((c) => c.id === 'settings') as Record<string, unknown>).enabled = false;
    const afterRaw = parseYaml(fs.readFileSync(path.join(modDir, 'module.yaml'), 'utf8'));
    assert.deepEqual(afterRaw, expected, 'only the presentation booleans changed; every other field is identical');
    validateManifest(afterRaw, 'atlas');
    assert.equal(fs.readFileSync(path.join(modDir, 'module.yaml'), 'utf8').includes('comments exercise'), false);

    const afterFiles = snapshotTree(modDir);
    assert.deepEqual(Object.keys(afterFiles).sort(), Object.keys(beforeFiles).sort(), 'no files added or removed');
    for (const rel of Object.keys(beforeFiles)) {
      if (rel === 'module.yaml') continue;
      assert.equal(afterFiles[rel], beforeFiles[rel], `${rel} stays byte-identical`);
    }
    assert.notEqual(afterFiles['module.yaml'], beforeFiles['module.yaml'], 'the manifest did change');
    assert.deepEqual(snapshotTree(dataDirPrivate), beforePrivate, 'private module data is untouched');

    const entries = await readVersionLogDetailed(dataDir, 10, 'private');
    const presentationCommit = entries.find((e) => e.subject.includes('module presentation edited'));
    assert.ok(presentationCommit, 'presentation edit is a versioned layer commit');
    assert.deepEqual(presentationCommit?.files, [{ status: 'M', path: 'modules/brauk/atlas/module.yaml' }]);

    const second = await fetch(url, { headers });
    const secondBody = (await second.json()) as { app: boolean; launcher: boolean; commands: { id: string; visible: boolean; enabled: boolean }[] };
    assert.equal(secondBody.app, false);
    assert.equal(secondBody.launcher, false);
    assert.deepEqual(secondBody.commands.map((c) => [c.id, c.visible, c.enabled]), [['open', false, true], ['settings', true, false]]);

    const index = await fetch(`${base}/api/modules`, { headers });
    const indexBody = (await index.json()) as { modules: { id: string; status: string; shell: { application: boolean; launcher: boolean } }[] };
    const atlas = indexBody.modules.find((m) => m.id === 'brauk/atlas');
    assert.equal(atlas?.status, 'loaded');
    assert.equal(atlas?.shell.application, false);
    assert.equal(atlas?.shell.launcher, false);
  } finally {
    server.close();
    server.closeAllConnections?.();
  }
});

test('Item 6 presentation validation: rejects bad patches, traversal, shipped modules and missing manifests', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-os6-val-'));
  const modDir = path.join(dataDir, 'modules', 'brauk', 'basic');
  fs.mkdirSync(modDir, { recursive: true });
  const manifest = [
    'title: Basic',
    'view: view.html',
    'shell:',
    '  version: 1',
    '  app: true',
    '  launcher: true',
    '  commands:',
    '    - id: open',
    '      title: Open Basic',
    '      action:',
    '        kind: route',
    '        route: "#/m/brauk/basic"',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(modDir, 'module.yaml'), manifest);
  fs.writeFileSync(path.join(modDir, 'view.html'), '<p>basic</p>\n');
  fs.mkdirSync(path.join(dataDir, 'modules', 'brauk', 'empty'), { recursive: true });

  const { server, base, headers } = await startServer(dataDir);
  const url = `${base}/api/admin/modules/brauk/basic/presentation`;
  const post = (p: string, body: unknown) => fetch(`${base}${p}`, {
    method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  try {
    const cases: { name: string; body: unknown; pattern: RegExp }[] = [
      { name: 'unknown top-level field', body: { app: false, title: 'Nope' }, pattern: /unknown presentation field "title"/ },
      { name: 'unknown command id', body: { commands: { ghost: { visible: false } } }, pattern: /unknown command id "ghost"/ },
      { name: 'non-boolean app', body: { app: 'yes' }, pattern: /app must be true or false/ },
      { name: 'non-boolean command flag', body: { commands: { open: { visible: 1 } } }, pattern: /commands\.open\.visible must be true or false/ },
      { name: 'unknown command field', body: { commands: { open: { hidden: true } } }, pattern: /unknown field "hidden"/ },
      { name: 'empty patch', body: {}, pattern: /no fields to update/ },
      { name: 'launcher without app', body: { app: false }, pattern: /shell\.launcher requires shell\.app/ },
    ];
    for (const c of cases) {
      const res = await post('/api/admin/modules/brauk/basic/presentation', c.body);
      assert.equal(res.status, 400, `${c.name} is a 400`);
      const body = (await res.json()) as { ok: boolean; error: string };
      assert.equal(body.ok, false);
      assert.match(body.error, c.pattern, c.name);
      assert.equal(fs.readFileSync(path.join(modDir, 'module.yaml'), 'utf8'), manifest, `${c.name} left the manifest byte-identical`);
    }

    for (const method of ['GET', 'POST'] as const) {
      const res = await fetch(`${base}/api/admin/modules/_core/admin/presentation`, {
        method, headers: { ...headers, ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) },
        ...(method === 'POST' ? { body: JSON.stringify({ app: false }) } : {}),
      });
      assert.equal(res.status, 403, `${method} shipped _core is a 403`);
      const body = (await res.json()) as { error: string };
      assert.match(body.error, /system_edit/);
    }

    const missing = await fetch(`${base}/api/admin/modules/brauk/missing/presentation`, { headers });
    assert.equal(missing.status, 404);
    const missingManifest = await fetch(`${base}/api/admin/modules/brauk/empty/presentation`, { headers });
    assert.equal(missingManifest.status, 404);
    assert.match(((await missingManifest.json()) as { error: string }).error, /manifest not found/);

    const traversalGet = await fetch(`${base}/api/admin/modules/..%2F..%2Fevil/x/presentation`, { headers });
    assert.equal(traversalGet.status, 400);
    assert.match(((await traversalGet.json()) as { error: string }).error, /invalid module author/);
    const traversalPost = await post('/api/admin/modules/brauk/basic%2F..%2Fevil/presentation', { app: false });
    assert.equal(traversalPost.status, 400);
    assert.match(((await traversalPost.json()) as { error: string }).error, /invalid module name/);

    assert.equal(readPresentation(dataDir, 'brauk', 'basic').id, 'brauk/basic');
    assert.throws(() => readPresentation(dataDir, '_core', 'admin'), (err: unknown) => err instanceof PresentationError && err.status === 403 && /system_edit/.test(err.message));
    assert.throws(() => readPresentation(dataDir, 'brauk', '../escape'), (err: unknown) => err instanceof PresentationError && err.status === 400);
    assert.throws(() => readPresentation(dataDir, 'brauk', 'empty'), (err: unknown) => err instanceof PresentationError && err.status === 404);
    await assert.rejects(
      () => updatePresentation(dataDir, '_core', 'admin', { app: false }),
      (err: unknown) => err instanceof PresentationError && err.status === 403 && /system_edit/.test(err.message),
    );
    await assert.rejects(
      () => updatePresentation(dataDir, 'brauk', 'empty', { app: false }),
      (err: unknown) => err instanceof PresentationError && err.status === 404 && /manifest not found/.test(err.message),
    );
  } finally {
    server.close();
    server.closeAllConnections?.();
  }
});

test('Item 6 presentation serializer: deterministic round-trip of nested manifests', () => {
  const raw = parseYaml(RICH_MANIFEST);
  const out = serializeYaml(raw);
  const reparsed = parseYaml(out);
  assert.deepEqual(reparsed, raw);
  assert.equal(serializeYaml(reparsed), out, 'serializer output is deterministic and idempotent');
  const manifest = validateManifest(reparsed, 'atlas');
  assert.deepEqual(manifest.tools.map((t) => t.name), ['atlas_ping']);
  assert.deepEqual(manifest.widgets.map((w) => w.id), ['atlas-board']);
  assert.deepEqual(manifest.shell.settings.map((s) => s.id), ['preferences']);
  assert.deepEqual(manifest.shell.menus.map((m) => m.commands), [['open', 'settings']]);
  assert.deepEqual(manifest.shell.context.map((c) => c.commands), [['open']]);

  const tricky: Record<string, unknown> = {
    title: 'Colon: value',
    list: ['a: b', 'plain', 'trail:'],
    emptyObj: {},
    emptyArr: [],
    nested: [[1, 2], [], { k: 'v: w' }],
    mapList: [{ id: 'x', deep: { arr: [{ a: true, b: -0.5 }] } }],
    quoted: ['"quoted"', "single'quote", 'line\nbreak'],
  };
  const trickyOut = serializeYaml(tricky);
  const trickyParsed = parseYaml(trickyOut);
  assert.deepEqual(trickyParsed, tricky);
  assert.equal(serializeYaml(trickyParsed), trickyOut);
});

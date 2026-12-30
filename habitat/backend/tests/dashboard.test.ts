import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  readLayout, writeLayout, tileRegistry, validateLayout, starterLayout,
  migrateLegacyLayout, setTileRegistrySource, setApplicationRegistrySource,
  type DashboardLayout, type DesktopLayout, type TileRegistry,
} from '../src/dashboard';
import type { DeclaredWidget } from '../src/modules';
import { flushVersioning } from '../src/versioning';

function tmpL2(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-dash-test-'));
}

function decl(id: string, title: string, spans: number[], extra: Partial<DeclaredWidget> = {}): DeclaredWidget {
  return { id, title, description: '', icon: '', spans, multiple: true, config: [], companion: false, ...extra };
}

const REF_CONFIG: DeclaredWidget['config'] = [
  { key: 'label', label: 'Label', type: 'text', default: 'Reference' },
  { key: 'note', label: 'Note', type: 'textarea', default: 'A quick reference.' },
];

const REG: TileRegistry = tileRegistry([
  { id: '_core/spaces', widgets: [decl('spaces', 'Spaces', [4])] },
  { id: '_core/panels', widgets: [decl('launchpad', 'Launchpad', [4])] },
  { id: '_core/dashboard-welcome', widgets: [decl('welcome', 'Welcome', [1, 2, 4], { multiple: false })] },
  { id: '_core/approvals', widgets: [decl('approvals', 'Approvals', [1, 2])] },
  { id: '_core/reference', widgets: [decl('reference', 'Reference', [1, 2], { description: 'Reference widget', config: REF_CONFIG, companion: true })] },
  { id: 'brauk/space-atlas', widgets: [decl('space-atlas', 'Space Atlas', [1, 2])] },
  { id: 'brauk/memory-atlas', widgets: [decl('memory-atlas', 'Memory Atlas', [1, 2])] },
  { id: 'brauk/starlog', widgets: [decl('starlog', 'Starlog', [1, 2])] },
  { id: '_core/time-travel', widgets: [decl('time-travel', 'Time Travel', [1, 2])] },
  { id: '_core/file-explorer', widgets: [decl('files', 'Files', [1, 2])] },
  { id: '_core/documentation', widgets: [decl('documentation', 'Documentation', [1, 2])] },
  { id: '_core/skills', widgets: [decl('skills', 'Skills', [1, 2])] },
]);

const APPS = new Map<string, { title: string; icon: string }>([
  ['_core/settings', { title: 'Settings', icon: 'tune' }],
  ['_core/file-explorer', { title: 'Files', icon: 'folder_open' }],
  ['_core/reference', { title: 'Reference', icon: 'library_books' }],
]);

test('desktop: first read seeds the v2 starter layout; reads never rewrite a v2 record', async () => {
  const l2 = tmpL2();
  const starter = starterLayout(l2);
  assert.equal(starter.version, 2);
  assert.ok(Array.isArray(starter.widgets));
  assert.ok(Array.isArray(starter.shortcuts));
  const first = readLayout(l2);
  assert.deepEqual(first, starter);
  assert.ok(fs.existsSync(path.join(l2, 'dashboard', 'layout.json')));
  await flushVersioning();
  const edited: DesktopLayout = { version: 2, widgets: [{ instance: 'spaces', type: '_core/spaces:spaces', span: 4 }], shortcuts: [{ id: 'core-settings', app: '_core/settings', pinned: false }] };
  fs.writeFileSync(path.join(l2, 'dashboard', 'layout.json'), JSON.stringify(edited));
  assert.deepEqual(readLayout(l2), edited);
});

test('desktop: legacy v1 Dashboard layout migrates explicitly, preserving order, spans, hidden and instance ids', async () => {
  const l2 = tmpL2();
  fs.mkdirSync(path.join(l2, 'dashboard'), { recursive: true });
  const legacy = {
    version: 1,
    tiles: [
      { instance: 'welcome', type: '_core/dashboard-welcome:welcome', span: 4 },
      { instance: 'reference', type: '_core/reference:reference', span: 2, hidden: true },
      { instance: 'spaces', type: '_core/spaces:spaces', span: 4 },
    ],
  };
  fs.writeFileSync(path.join(l2, 'dashboard', 'layout.json'), JSON.stringify(legacy));
  const migrated = readLayout(l2);
  assert.deepEqual(migrated, {
    version: 2,
    widgets: [
      { instance: 'welcome', type: '_core/dashboard-welcome:welcome', span: 4 },
      { instance: 'reference', type: '_core/reference:reference', span: 2, hidden: true },
      { instance: 'spaces', type: '_core/spaces:spaces', span: 4 },
    ],
    shortcuts: [],
  });
  const onDisk = JSON.parse(fs.readFileSync(path.join(l2, 'dashboard', 'layout.json'), 'utf8')) as DesktopLayout;
  assert.equal(onDisk.version, 2);
  assert.deepEqual(onDisk.widgets.map((w) => w.instance), ['welcome', 'reference', 'spaces']);
  await flushVersioning();
  // The migration is versioned (a private commit exists for the written record).
  const git = await import('node:child_process');
  const log = git.execFileSync('git', ['-C', l2, 'log', '--format=%s', '--', 'dashboard/layout.json'], { encoding: 'utf8' });
  assert.match(log, /desktop migrate v1 -> v2/);
});

test('desktop: a future-version record is refused and left byte-for-byte untouched', () => {
  const l2 = tmpL2();
  fs.mkdirSync(path.join(l2, 'dashboard'), { recursive: true });
  const future = JSON.stringify({ version: 9, anything: ['kept'] }) + '\n';
  const file = path.join(l2, 'dashboard', 'layout.json');
  fs.writeFileSync(file, future);
  assert.throws(() => readLayout(l2), /newer than this habitat supports/);
  assert.equal(fs.readFileSync(file, 'utf8'), future);
});

test('desktop: validation enforces registered widgets, spans, unique ids, instances, config schema and shortcuts', () => {
  assert.equal(validateLayout(starterLayout(tmpL2()), REG, APPS), null);
  const base = (widgets: DesktopLayout['widgets'], shortcuts: DesktopLayout['shortcuts'] = []): DesktopLayout => ({ version: 2, widgets, shortcuts });

  assert.match(validateLayout(base([{ instance: 'x', type: '_core/nope:nope', span: 1 }]), REG, APPS) ?? '', /not registered/);
  assert.match(validateLayout(base([{ instance: 'spaces', type: '_core/spaces:spaces', span: 2 }]), REG, APPS) ?? '', /not declared/);
  assert.match(validateLayout(base([
    { instance: 'a', type: '_core/spaces:spaces', span: 4 },
    { instance: 'a', type: '_core/panels:launchpad', span: 4 },
  ]), REG, APPS) ?? '', /duplicated/);

  // Multiple instances are allowed when the declaration says multiple: true.
  assert.equal(validateLayout(base([
    { instance: 'ref-a', type: '_core/reference:reference', span: 2, config: { label: 'Left', note: 'First' } },
    { instance: 'ref-b', type: '_core/reference:reference', span: 1, config: { label: 'Right' } },
  ]), REG, APPS), null);
  // Single-instance widgets still refuse a second placement.
  assert.match(validateLayout(base([
    { instance: 'w1', type: '_core/dashboard-welcome:welcome', span: 4 },
    { instance: 'w2', type: '_core/dashboard-welcome:welcome', span: 2 },
  ]), REG, APPS) ?? '', /single-instance/);

  // Per-instance config is validated strictly against the declaration.
  assert.match(validateLayout(base([{ instance: 'r', type: '_core/reference:reference', span: 2, config: { nope: 'x' } }]), REG, APPS) ?? '', /unknown config key/);
  assert.match(validateLayout(base([{ instance: 'r', type: '_core/reference:reference', span: 2, config: { label: 42 } }]), REG, APPS) ?? '', /must be a string/);
  assert.match(validateLayout(base([{ instance: 'r', type: '_core/reference:reference', span: 2, config: [] as unknown as Record<string, unknown> }]), REG, APPS) ?? '', /config must be an object/);

  // Shortcuts: loaded application required, ids unique across widgets and shortcuts.
  assert.equal(validateLayout(base([], [{ id: 'files', app: '_core/file-explorer', pinned: true }]), REG, APPS), null);
  assert.match(validateLayout(base([], [{ id: 'ghost', app: '_core/not-real' }]), REG, APPS) ?? '', /not a loaded application/);
  assert.match(validateLayout(base([{ instance: 'files', type: '_core/file-explorer:files', span: 2 }], [{ id: 'files', app: '_core/file-explorer' }]), REG, APPS) ?? '', /duplicated/);
  assert.match(validateLayout(base([], [{ id: 'x', app: '_core/file-explorer', pinned: 'yes' as unknown as boolean }]), REG, APPS) ?? '', /pinned must be a boolean/);
  assert.match(validateLayout({ version: 2, widgets: [] }, REG, APPS) ?? '', /shortcuts must be a list/);

  assert.throws(() => writeLayout(tmpL2(), base([{ instance: 'x', type: '_core/nope:nope', span: 1 }]), REG, APPS), /not registered/);
});

test('desktop tools: risk classes are as designed, migrated calls work, instances/config/shortcuts persist', async () => {
  const { TOOLS } = await import('../src/tools');
  setTileRegistrySource(() => REG);
  setApplicationRegistrySource(() => APPS);
  try {
    const byName = new Map(TOOLS.map((t) => [t.name, t]));
    assert.equal(byName.get('dashboard_get')?.risk, 'safe');
    for (const n of [
      'dashboard_add_tile', 'dashboard_remove_tile', 'dashboard_move_tile', 'dashboard_set_span',
      'dashboard_configure_tile', 'dashboard_add_shortcut', 'dashboard_remove_shortcut', 'dashboard_set_shortcut_pinned',
    ]) {
      assert.equal(byName.get(n)?.risk, 'gated', `${n} must be gated`);
    }
    assert.ok(![...byName.keys()].filter((n) => n.startsWith('dashboard') || n.startsWith('desktop')).some((n) => /delete|destroy/.test(n)), 'no desktop-delete verb exists');

    const l2 = tmpL2();
    const ctx = { dataDir: l2 };
    const get = byName.get('dashboard_get')!;
    const parsed = JSON.parse(String(await get.execute({}, ctx))) as {
      layout: DesktopLayout;
      registry: { type: string; description: string; multiple: boolean; companion: boolean; app: string | null; config: unknown[] }[];
      applications: { id: string }[];
    };
    assert.equal(parsed.layout.version, 2);
    assert.equal(parsed.layout.widgets.length, starterLayout(l2).widgets.length);
    const refReg = parsed.registry.find((r) => r.type === '_core/reference:reference');
    assert.ok(refReg && refReg.description && refReg.multiple === true && refReg.companion === true && refReg.app === '_core/reference');
    assert.equal(refReg?.config.length, 2);
    assert.ok(parsed.applications.some((a) => a.id === '_core/settings'));

    const add = byName.get('dashboard_add_tile')!;
    // Legacy dashboard_* calls remain migrated equivalents; multi-instance types may be added again.
    const addA = String(await add.execute({ type: '_core/reference:reference', span: 2, config: { label: 'Left', note: 'First instance' } }, ctx));
    assert.match(addA, /added widget reference/);
    const addB = String(await add.execute({ type: '_core/reference:reference', span: 1, instance: 'reference-right', config: { label: 'Right' } }, ctx));
    assert.match(addB, /added widget reference-right/);
    await assert.rejects(() => add.execute({ type: '_core/reference:reference', config: { unknown: 'x' } }, ctx), /unknown config key/);
    await assert.rejects(() => add.execute({ type: '_core/dashboard-welcome:welcome' }, ctx), /single-instance/);
    await assert.rejects(() => add.execute({ type: '_core/nope:nope' }, ctx), /not registered/);

    const configure = byName.get('dashboard_configure_tile')!;
    await configure.execute({ instance: 'reference-right', config: { label: 'Right', note: 'Changed right' } }, ctx);
    await assert.rejects(() => configure.execute({ instance: 'reference-right', config: { label: 9 } }, ctx), /must be a string/);

    const move = byName.get('dashboard_move_tile')!;
    await move.execute({ instance: 'reference-right', before: 'welcome' }, ctx);
    const setSpan = byName.get('dashboard_set_span')!;
    await assert.rejects(() => setSpan.execute({ instance: 'reference-right', span: 4 }, ctx), /not declared/);
    await setSpan.execute({ instance: 'reference-right', span: 2 }, ctx);

    // Removing one instance leaves the sibling instance and its config intact.
    const remove = byName.get('dashboard_remove_tile')!;
    await remove.execute({ instance: 'reference' }, ctx);
    let final = readLayout(l2);
    assert.equal(final.widgets.find((w) => w.instance === 'reference'), undefined);
    assert.deepEqual(final.widgets.find((w) => w.instance === 'reference-right')?.config, { label: 'Right', note: 'Changed right' });
    assert.equal(final.widgets[0].instance, 'reference-right');

    // App shortcuts: add, pin/unpin, reject duplicates and unknown apps, remove.
    const addShortcut = byName.get('dashboard_add_shortcut')!;
    const pinned = String(await addShortcut.execute({ app: '_core/settings', pinned: true }, ctx));
    assert.match(pinned, /added shortcut/);
    await assert.rejects(() => addShortcut.execute({ app: '_core/settings' }, ctx), /already exists/);
    await assert.rejects(() => addShortcut.execute({ app: '_core/not-real' }, ctx), /not a loaded application/);
    const pin = byName.get('dashboard_set_shortcut_pinned')!;
    await pin.execute({ id: 'core-settings', pinned: false }, ctx);
    final = readLayout(l2);
    assert.deepEqual(final.shortcuts, [{ id: 'core-settings', app: '_core/settings', pinned: false }]);
    const removeShortcut = byName.get('dashboard_remove_shortcut')!;
    await removeShortcut.execute({ id: 'core-settings' }, ctx);
    assert.deepEqual(readLayout(l2).shortcuts, []);

    await flushVersioning();
  } finally {
    setTileRegistrySource(() => new Map());
    setApplicationRegistrySource(() => new Map());
  }
});

test('desktop: write → read round trip persists widgets, configs and shortcuts', async () => {
  const l2 = tmpL2();
  const layout: DesktopLayout = {
    version: 2,
    widgets: [
      { instance: 'launchpad', type: '_core/panels:launchpad', span: 4 },
      { instance: 'welcome', type: '_core/dashboard-welcome:welcome', span: 1, hidden: true },
      { instance: 'ref-a', type: '_core/reference:reference', span: 2, config: { label: 'One' } },
      { instance: 'ref-b', type: '_core/reference:reference', span: 2, config: { label: 'Two' } },
    ],
    shortcuts: [{ id: 'files', app: '_core/file-explorer', title: 'Files', pinned: true }],
  };
  writeLayout(l2, layout, REG, APPS);
  await flushVersioning();
  assert.deepEqual(readLayout(l2), layout);
});

test('desktop: legacy migration helper validates its input shape', () => {
  assert.throws(() => migrateLegacyLayout({ version: 1, tiles: [{ instance: 'x', type: 't', span: 1 } as never].map(() => null as never) } as never), /corrupt/);
});

test('desktop: every shipped core widget provider uses the revised widgets declaration and ext/widgets fragment', () => {
  const core = path.resolve(__dirname, '../../../modules/_core');
  const providers: [string, string][] = [
    ['approvals', 'approvals'], ['dashboard-welcome', 'welcome'], ['documentation', 'documentation'],
    ['file-explorer', 'files'], ['panels', 'launchpad'], ['reference', 'reference'],
    ['skills', 'skills'], ['spaces', 'spaces'], ['time-travel', 'time-travel'],
  ];
  for (const [moduleName, widgetId] of providers) {
    const dir = path.join(core, moduleName);
    const yaml = fs.readFileSync(path.join(dir, 'module.yaml'), 'utf8');
    assert.match(yaml, /^widgets:/m, `${moduleName} declares widgets`);
    assert.doesNotMatch(yaml, /^tiles:/m, `${moduleName} has no legacy tiles declaration`);
    assert.ok(fs.existsSync(path.join(dir, 'ext', 'widgets', `${widgetId}.html`)), `${moduleName} ext/widgets/${widgetId}.html exists`);
    assert.equal(fs.existsSync(path.join(dir, 'ext', 'tiles')), false, `${moduleName} ext/tiles retired`);
  }
});

test('files door: three layers — virtual root, L0 read-only, L1 validated, L2 writable', async () => {
  const { listFiles, readFileText, writeFileText, createFolder, deletePaths, copyPaths, setL0Root } = await import('../src/files');
  const l2 = tmpL2();
  const l0 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-l0-'));
  fs.mkdirSync(path.join(l0, 'modules', '_core'), { recursive: true });
  fs.mkdirSync(path.join(l0, 'authoring'), { recursive: true });
  fs.writeFileSync(path.join(l0, 'modules', '_core', 'shipped.md'), 'shipped');
  fs.writeFileSync(path.join(l0, 'authoring', 'kit.md'), 'kit');
  setL0Root(l0);
  fs.mkdirSync(path.join(l2, 'system', 'authoring'), { recursive: true });
  fs.writeFileSync(path.join(l2, 'system', 'authoring', 'kit.md'), 'product kit');
  // Virtual root lists exactly the three layers.
  const root = listFiles(l2, '');
  assert.deepEqual(root?.entries.map((e) => e.name), ['L0', 'L1', 'L2']);
  // L0 reads work.
  assert.deepEqual(listFiles(l2, 'L0')?.entries.map((e) => e.name), ['authoring', 'modules']);
  assert.equal((readFileText(l2, 'L0/modules/_core/shipped.md') as { content?: string })?.content, 'shipped');
  // L1 reads product source only; direct writes are refused for validation.
  assert.equal((readFileText(l2, 'L1/authoring/kit.md') as { content?: string })?.content, 'product kit');
  assert.equal(readFileText(l2, 'L1/profile.json'), null);
  const l1Write = writeFileText(l2, 'L1/authoring/kit.md', 'x') as { ok: boolean; error?: string };
  assert.equal(l1Write.ok, false);
  assert.match(l1Write.error ?? '', /validated system changesets/);
  // Every L0 write verb refuses by name.
  for (const attempt of [
    () => writeFileText(l2, 'L0/modules/new.md', 'x'),
    () => createFolder(l2, 'L0/modules/newdir'),
    () => deletePaths(l2, ['L0/modules/_core/shipped.md']),
    () => copyPaths(l2, ['L2/profile.json'], 'L0/modules'),
  ]) {
    const r = attempt() as { ok: boolean; error?: string };
    assert.equal(r.ok, false);
    assert.match(r.error ?? '', /L0 is read-only/);
  }
  // L2 writes work, bare and prefixed; copying OUT of L0 into L2 works.
  assert.equal((writeFileText(l2, 'L2/brauk-note.md', 'hi') as { ok: boolean }).ok, true);
  assert.equal((copyPaths(l2, ['L0/modules/_core/shipped.md'], 'L2') as { ok: boolean }).ok, true);
  assert.equal((readFileText(l2, 'shipped.md') as { content?: string })?.content, 'shipped');
  // Reserved private machinery is invisible and unreachable via bare paths.
  assert.equal(writeFileText(l2, 'system/authoring/kit.md', 'x').ok, false);
  assert.equal(writeFileText(l2, '.service/auth.json', 'x').ok, false);
  // Cross-layer escapes still fail: L0/.. never reaches L2's files.
  assert.equal(readFileText(l2, 'L0/../brauk-note.md'), null);
  assert.equal(listFiles(l2, 'L1/../..'), null);
  setL0Root('/opt/ca');
});

test('server boot guarantees the brauk/ user home exists in a fresh layer', async () => {
  const { createServer } = await import('../src/server');
  const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-fresh-'));
  const server = createServer(fresh);
  assert.ok(fs.existsSync(path.join(fresh, 'brauk')));
  await new Promise<void>((r) => server.close(() => r()));
});

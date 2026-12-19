import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { readLayout, writeLayout, tileRegistry, validateLayout, STARTER_LAYOUT, type DashboardLayout } from '../src/dashboard';
import { flushVersioning } from '../src/versioning';

function tmpL2(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-dash-test-'));
}

const REG = tileRegistry([
  { id: '_core/spaces', tiles: [{ id: 'spaces', title: 'Spaces', icon: '', spans: [4] }] },
  { id: '_core/panels', tiles: [{ id: 'launchpad', title: 'Launchpad', icon: '', spans: [4] }] },
  { id: '_core/dashboard-welcome', tiles: [{ id: 'welcome', title: 'Welcome', icon: '', spans: [1, 2, 4] }] },
  { id: '_core/approvals', tiles: [{ id: 'approvals', title: 'Approvals', icon: '', spans: [1, 2] }] },
  { id: '_core/reference', tiles: [{ id: 'reference', title: 'Reference', icon: '', spans: [1, 2] }] },
  { id: 'brauk/space-atlas', tiles: [{ id: 'space-atlas', title: 'Space Atlas', icon: '', spans: [1, 2] }] },
  { id: 'brauk/memory-atlas', tiles: [{ id: 'memory-atlas', title: 'Memory Atlas', icon: '', spans: [1, 2] }] },
  { id: 'brauk/starlog', tiles: [{ id: 'starlog', title: 'Starlog', icon: '', spans: [1, 2] }] },
  { id: '_core/time-travel', tiles: [{ id: 'time-travel', title: 'Time Travel', icon: '', spans: [1, 2] }] },
  { id: '_core/file-explorer', tiles: [{ id: 'files', title: 'Files', icon: '', spans: [1, 2] }] },
  { id: '_core/documentation', tiles: [{ id: 'documentation', title: 'Documentation', icon: '', spans: [1, 2] }] },
  { id: '_core/skills', tiles: [{ id: 'skills', title: 'Skills', icon: '', spans: [1, 2] }] },
]);

test('dashboard: first read seeds the starter layout; the seed is written once', async () => {
  const l2 = tmpL2();
  const first = readLayout(l2);
  assert.deepEqual(first, STARTER_LAYOUT);
  assert.ok(fs.existsSync(path.join(l2, 'dashboard', 'layout.json')));
  await flushVersioning();
  // A hand edit survives the next read — reads never rewrite.
  const edited: DashboardLayout = { version: 1, tiles: [{ instance: 'spaces', type: '_core/spaces:spaces', span: 4 }] };
  fs.writeFileSync(path.join(l2, 'dashboard', 'layout.json'), JSON.stringify(edited));
  assert.deepEqual(readLayout(l2), edited);
});

test('dashboard: validation rejects unknown types, undeclared spans, duplicate instances', () => {
  assert.equal(validateLayout(STARTER_LAYOUT, REG), null);
  const unknown: DashboardLayout = { version: 1, tiles: [{ instance: 'x', type: '_core/nope:nope', span: 1 }] };
  assert.match(validateLayout(unknown, REG) ?? '', /not registered/);
  const badSpan: DashboardLayout = { version: 1, tiles: [{ instance: 'spaces', type: '_core/spaces:spaces', span: 2 }] };
  assert.match(validateLayout(badSpan, REG) ?? '', /not declared/);
  const dup: DashboardLayout = { version: 1, tiles: [
    { instance: 'a', type: '_core/spaces:spaces', span: 4 },
    { instance: 'a', type: '_core/panels:launchpad', span: 4 },
  ] };
  assert.match(validateLayout(dup, REG) ?? '', /duplicated/);
  const dupType: DashboardLayout = { version: 1, tiles: [
    { instance: 'a', type: '_core/spaces:spaces', span: 4 },
    { instance: 'b', type: '_core/spaces:spaces', span: 4 },
  ] };
  assert.match(validateLayout(dupType, REG) ?? '', /more than once/);
  assert.throws(() => writeLayout(tmpL2(), unknown, REG), /not registered/);
});

test('dashboard tools: risk classes are as designed, mutations validate and persist', async () => {
  const { TOOLS } = await import('../src/tools');
  const { setTileRegistrySource } = await import('../src/dashboard');
  setTileRegistrySource(() => REG);
  const byName = new Map(TOOLS.map((t) => [t.name, t]));
  assert.equal(byName.get('dashboard_get')?.risk, 'safe');
  for (const n of ['dashboard_add_tile', 'dashboard_remove_tile', 'dashboard_move_tile', 'dashboard_set_span']) {
    assert.equal(byName.get(n)?.risk, 'gated', `${n} must be gated`);
  }
  assert.ok(![...byName.keys()].filter((n) => n.startsWith('dashboard')).some((n) => /delete|destroy/.test(n)), 'no dashboard-delete verb exists');
  const l2 = tmpL2();
  const ctx = { dataDir: l2 };
  const get = byName.get('dashboard_get')!;
  const parsed = JSON.parse(String(await get.execute({}, ctx))) as { layout: DashboardLayout };
  assert.equal(parsed.layout.tiles.length, STARTER_LAYOUT.tiles.length);
  const add = byName.get('dashboard_add_tile')!;
  // skills is already in the starter layout — a second placement is refused.
  await assert.rejects(() => add.execute({ type: '_core/skills:skills' }, ctx), /already placed/);
  await assert.rejects(() => add.execute({ type: '_core/nope:nope' }, ctx), /not registered/);
  const remove = byName.get('dashboard_remove_tile')!;
  await remove.execute({ instance: 'skills' }, ctx);
  const added = String(await add.execute({ type: '_core/skills:skills', span: 1, before: 'welcome' }, ctx));
  assert.match(added, /added tile skills/);
  const move = byName.get('dashboard_move_tile')!;
  await move.execute({ instance: 'skills' }, ctx);
  const setSpan = byName.get('dashboard_set_span')!;
  await assert.rejects(() => setSpan.execute({ instance: 'skills', span: 4 }, ctx), /not declared/);
  await setSpan.execute({ instance: 'skills', span: 2 }, ctx);
  await flushVersioning();
  const final = readLayout(l2);
  assert.equal(final.tiles[final.tiles.length - 1].instance, 'skills');
  assert.equal(final.tiles[final.tiles.length - 1].span, 2);
  setTileRegistrySource(() => new Map());
});

test('dashboard: write → read round trip persists the layout', async () => {
  const l2 = tmpL2();
  const layout: DashboardLayout = { version: 1, tiles: [
    { instance: 'launchpad', type: '_core/panels:launchpad', span: 4 },
    { instance: 'welcome', type: '_core/dashboard-welcome:welcome', span: 1, hidden: true },
  ] };
  writeLayout(l2, layout, REG);
  await flushVersioning();
  assert.deepEqual(readLayout(l2), layout);
});

test('files door: two layers — virtual root, L0 read-only, L1 writable', async () => {
  const { listFiles, readFileText, writeFileText, createFolder, deletePaths, copyPaths, setL0Root } = await import('../src/files');
  const l1 = tmpL2();
  const l0 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-l0-'));
  fs.mkdirSync(path.join(l0, 'modules'), { recursive: true });
  fs.writeFileSync(path.join(l0, 'modules', 'shipped.md'), 'shipped');
  setL0Root(l0);
  // Virtual root lists exactly the two layers.
  const root = listFiles(l1, '');
  assert.deepEqual(root?.entries.map((e) => e.name), ['L0', 'L1']);
  // L0 reads work.
  assert.deepEqual(listFiles(l1, 'L0')?.entries.map((e) => e.name), ['modules']);
  assert.equal((readFileText(l1, 'L0/modules/shipped.md') as { content?: string })?.content, 'shipped');
  // Every L0 write verb refuses by name.
  for (const attempt of [
    () => writeFileText(l1, 'L0/modules/new.md', 'x'),
    () => createFolder(l1, 'L0/modules/newdir'),
    () => deletePaths(l1, ['L0/modules/shipped.md']),
    () => copyPaths(l1, ['L1/profile.json'], 'L0/modules'),
  ]) {
    const r = attempt() as { ok: boolean; error?: string };
    assert.equal(r.ok, false);
    assert.match(r.error ?? '', /L0 is read-only/);
  }
  // L1 writes work, bare and prefixed; copying OUT of L0 into L1 works.
  assert.equal((writeFileText(l1, 'L1/brauk-note.md', 'hi') as { ok: boolean }).ok, true);
  assert.equal((copyPaths(l1, ['L0/modules/shipped.md'], 'L1') as { ok: boolean }).ok, true);
  assert.equal((readFileText(l1, 'shipped.md') as { content?: string })?.content, 'shipped');
  // Cross-layer escapes still fail: L0/.. never reaches L1's files.
  assert.equal(readFileText(l1, 'L0/../brauk-note.md'), null);
  assert.equal(listFiles(l1, 'L1/../..'), null);
  setL0Root('/opt/ca');
});

test('server boot guarantees the brauk/ user home exists in a fresh layer', async () => {
  const { createServer } = await import('../src/server');
  const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-fresh-'));
  const server = createServer(fresh);
  assert.ok(fs.existsSync(path.join(fresh, 'brauk')));
  await new Promise<void>((r) => server.close(() => r()));
});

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
  const ctx = { l2Dir: l2 };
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

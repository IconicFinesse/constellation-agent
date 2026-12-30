import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  SpacesStore, SPACE_SCHEMA_VERSION, validateSpaceSurface, validateSpaceYamlSchema,
  type SpaceSurface,
} from '../src/spaces';
import { TOOLS, toolByName } from '../src/tools';
import { setActiveHost } from '../src/modules';
import { runTurn, type TurnDeps } from '../src/engine';
import { CONFIG_DEFAULTS } from '../src/config';
import { TrailStore } from '../src/trail';
import type { CallResult } from '../src/provider';
import { flushVersioning } from '../src/versioning';

function tmpL2(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-spaces-os4-'));
}

test('OS Item 4 migration: legacy v1 space records read as schema v2 Canvas without moving cards', () => {
  const l2 = tmpL2();
  const dir = path.join(l2, 'spaces', 'legacy');
  fs.mkdirSync(path.join(dir, 'widgets'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'widgets', 'notes.yaml'), 'title: "Notes"\nbody: "old"\n');
  fs.writeFileSync(path.join(dir, 'widgets', 'clock.ts'), 'export {};\n');
  const legacyYaml = [
    'title: "Legacy Lab"',
    'icon: "science"',
    'color: "#59f0a8"',
    'instructions: "Keep watch."',
    'widget_order:',
    '  - notes',
    '  - clock',
    'layout:',
    '  notes:',
    '    position: "2,1"',
    '    size: "6x3"',
    '  clock:',
    '    position: "8,1"',
    '    size: "4x3"',
    '    minimized: true',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'space.yaml'), legacyYaml);
  const store = new SpacesStore(l2);
  const space = store.read('legacy');
  assert.ok(space);
  assert.equal(space.version, 2);
  assert.equal(space.mode, 'canvas');
  assert.equal(space.focused, null);
  assert.equal(space.surfaces?.length, 2);
  assert.deepEqual(space.layout, {
    notes: { position: '2,1', size: '6x3' },
    clock: { position: '8,1', size: '4x3', minimized: true },
  });
  const notes = space.surfaces?.find((s) => s.instance === 'notes') as SpaceSurface;
  assert.equal(notes.kind, 'space-native-widget');
  assert.equal(notes.owner, 'space');
  assert.deepEqual(notes.placement?.canvas, { position: '2,1', size: '6x3' });
  const clock = space.surfaces?.find((s) => s.instance === 'clock') as SpaceSurface;
  assert.deepEqual(clock.placement?.canvas, { position: '8,1', size: '4x3', minimized: true });
  // Reading a legacy record does not silently rewrite it.
  assert.equal(fs.readFileSync(path.join(dir, 'space.yaml'), 'utf8'), legacyYaml);
  // A mode change migrates the record to v2 while preserving Canvas placements.
  const focused = store.setMode('legacy', 'focus', 'clock');
  assert.ok(focused);
  assert.equal(focused.mode, 'focus');
  assert.equal(focused.focused, 'clock');
  assert.deepEqual(focused.layout, space.layout);
  const written = fs.readFileSync(path.join(dir, 'space.yaml'), 'utf8');
  assert.match(written, /^version: 2$/m);
  assert.match(written, /^mode: focus$/m);
  assert.match(written, /^surfaces: /m);
  assert.deepEqual(new SpacesStore(l2).read('legacy')?.layout, space.layout);
});

test('OS Item 4: Focus/Tiling changes never corrupt saved Canvas arrangements', () => {
  const l2 = tmpL2();
  const store = new SpacesStore(l2);
  store.create('lab', 'Lab');
  store.upsertWidget('lab', 'a', 'yaml', 'title: "A"\n');
  store.upsertWidget('lab', 'b', 'yaml', 'title: "B"\n');
  store.setLayout('lab', { a: { position: '0,0', size: '6x3' }, b: { position: '6,0', size: '6x4' } });
  const before = store.read('lab')?.layout;
  store.setMode('lab', 'tiling', 'b');
  let space = store.setFocused('lab', 'a');
  assert.ok(space);
  // Update tiling placement only; canvas placement is preserved.
  const surfB = space.surfaces.find((s) => s.instance === 'b') as SpaceSurface;
  space = store.upsertSurface('lab', { ...surfB, placement: { ...(surfB.placement ?? {}), tiling: { slot: 1, span: 2 } } });
  assert.ok(space);
  assert.deepEqual(space.surfaces.find((s) => s.instance === 'b')?.placement?.canvas, { position: '6,0', size: '6x4' });
  assert.deepEqual(space.surfaces.find((s) => s.instance === 'b')?.placement?.tiling, { slot: 1, span: 2 });
  store.setMode('lab', 'focus', 'b');
  store.setMode('lab', 'canvas');
  space = store.read('lab');
  assert.deepEqual(space?.layout, before);
  assert.deepEqual(space?.surfaces.find((s) => s.instance === 'a')?.placement?.canvas, { position: '0,0', size: '6x3' });
  assert.deepEqual(space?.surfaces.find((s) => s.instance === 'b')?.placement?.canvas, { position: '6,0', size: '6x4' });
});

test('OS Item 4: schema validation rejects future versions and malformed surfaces without overwriting', () => {
  const l2 = tmpL2();
  const dir = path.join(l2, 'spaces', 'future');
  fs.mkdirSync(path.join(dir, 'widgets'), { recursive: true });
  const futureYaml = 'version: 99\ntitle: "Future"\nmode: canvas\nsurfaces: []\n';
  fs.writeFileSync(path.join(dir, 'space.yaml'), futureYaml);
  const store = new SpacesStore(l2);
  assert.equal(validateSpaceYamlSchema(futureYaml).error?.includes('newer than this habitat supports'), true);
  assert.throws(() => store.read('future'), /newer than this habitat supports/);
  assert.throws(() => store.setLayout('future', {}), /newer than this habitat supports/);
  assert.equal(fs.readFileSync(path.join(dir, 'space.yaml'), 'utf8'), futureYaml, 'future record untouched');
  assert.deepEqual(store.list(), [], 'future record is not listed as writable');
  assert.equal(validateSpaceYamlSchema('version: 1\ntitle: "Old"\nwidget_order: []\n').error, null);
  assert.equal(validateSpaceYamlSchema('version: 2\ntitle: "New"\nmode: tiling\nsurfaces: []\n').error, null);
  assert.equal(SPACE_SCHEMA_VERSION, 2);

  assert.match(validateSpaceSurface({ instance: 'x', owner: 'space', kind: 'app' }) ?? '', /owner invalid|must not have widgetId|owner must/);
  assert.equal(validateSpaceSurface({ instance: 'x', owner: 'space', kind: 'space-native-widget' }), null);
  assert.equal(validateSpaceSurface({ instance: 'x', owner: '_core/spaces', kind: 'app' }), null);
  assert.equal(validateSpaceSurface({ instance: 'x', owner: '_core/spaces', kind: 'module-widget', widgetId: 'spaces' }), null);
  assert.match(validateSpaceSurface({ instance: 'x', owner: '_core/spaces', kind: 'module-widget' }) ?? '', /widgetId/);
  assert.match(validateSpaceSurface({ instance: 'x', owner: 'space', kind: 'space-native-widget', extra: 1 }) ?? '', /unknown field/);
  assert.match(validateSpaceSurface({ instance: 'x', owner: '_core/spaces', kind: 'app', placement: { floating: { x: 1 } } }) ?? '', /unknown mode/);
});

test('OS Item 4 singleton/multi declarations and distinct instance state', () => {
  const l2 = tmpL2();
  const modules = [
    { id: '_core/single', instances: 'singleton' as const, widgets: [] },
    { id: '_core/multi', instances: 'multi' as const, widgets: [{ id: 'note', multiple: true }, { id: 'only', multiple: false }] },
  ];
  const store = new SpacesStore(l2, { modules: () => modules });
  store.create('lab', 'Lab');
  store.upsertSurface('lab', { instance: 'one', owner: '_core/single', kind: 'app', config: { label: 'One' } });
  assert.throws(() => store.upsertSurface('lab', { instance: 'two', owner: '_core/single', kind: 'app' }), /singleton/);
  assert.equal(store.read('lab')?.surfaces.length, 1);

  store.upsertSurface('lab', { instance: 'm1', owner: '_core/multi', kind: 'app', config: { label: 'Left' } });
  store.upsertSurface('lab', { instance: 'm2', owner: '_core/multi', kind: 'app', config: { label: 'Right' } });
  const after = store.read('lab');
  assert.equal(after?.surfaces.length, 3);
  assert.deepEqual(after?.surfaces.find((s) => s.instance === 'm1')?.config, { label: 'Left' });
  assert.deepEqual(after?.surfaces.find((s) => s.instance === 'm2')?.config, { label: 'Right' });
  assert.ok(after?.surfaces.some((s) => s.instance === 'm1'));
  assert.ok(after?.surfaces.some((s) => s.instance === 'm2'));

  store.upsertSurface('lab', { instance: 'w1', owner: '_core/multi', kind: 'module-widget', widgetId: 'only' });
  assert.throws(() => store.upsertSurface('lab', { instance: 'w2', owner: '_core/multi', kind: 'module-widget', widgetId: 'only' }), /single-instance/);
  store.upsertSurface('lab', { instance: 'n1', owner: '_core/multi', kind: 'module-widget', widgetId: 'note' });
  store.upsertSurface('lab', { instance: 'n2', owner: '_core/multi', kind: 'module-widget', widgetId: 'note' });
  assert.equal(store.read('lab')?.surfaces.length, 6);
  assert.throws(() => store.upsertSurface('lab', { instance: 'ghost', owner: '_core/missing', kind: 'app' }), /not loaded/);
  assert.throws(() => store.upsertSurface('lab', { instance: 'badw', owner: '_core/multi', kind: 'module-widget', widgetId: 'missing' }), /does not declare widget/);

  // Removing one instance leaves sibling instances and their config untouched.
  const slim = store.removeSurface('lab', 'm1');
  assert.ok(slim);
  assert.equal(slim.surfaces.length, 5);
  assert.deepEqual(slim.surfaces.find((s) => s.instance === 'm2')?.config, { label: 'Right' });
});

test('OS Item 4 Space agent tools: safe reads vs gated layout writes, no Desktop delete', async () => {
  const l2 = tmpL2();
  const fakeHost = {
    listModules: () => [
      { id: '_core/single', status: 'loaded', title: 'Single', icon: 'apps', shell: { application: true }, instances: 'singleton', widgets: [] },
      { id: '_core/multi', status: 'loaded', title: 'Multi', icon: 'apps', shell: { application: true }, instances: 'multi', widgets: [{ id: 'note', title: 'Note', multiple: true }] },
    ],
  };
  setActiveHost(fakeHost as never);
  try {
    const byName = new Map(TOOLS.map((t) => [t.name, t]));
    assert.equal(byName.get('space_get')?.risk, 'safe');
    for (const n of ['space_create', 'space_add_surface', 'space_remove_surface', 'space_set_mode', 'space_focus', 'space_set_placement']) {
      assert.equal(byName.get(n)?.risk, 'gated', `${n} must be gated`);
    }
    assert.ok(![...byName.keys()].some((n) => /space.*delete|delete.*space/.test(n)), 'no desktop/space delete tool verb');
    const ctx = { dataDir: l2 };

    const get = byName.get('space_get')!;
    const empty = JSON.parse(String(await get.execute({}, ctx))) as { spaces: unknown[]; catalog: { applications: { id: string }[] } };
    assert.deepEqual(empty.spaces, []);
    assert.ok(empty.catalog.applications.some((a) => a.id === '_core/single'));

    await byName.get('space_create')!.execute({ id: 'lab', title: 'Lab' }, ctx);
    await byName.get('space_add_surface')!.execute({ space: 'lab', kind: 'app', owner: '_core/single', instance: 'single-a' }, ctx);
    await assert.rejects(() => byName.get('space_add_surface')!.execute({ space: 'lab', kind: 'app', owner: '_core/single' }, ctx), /singleton/);
    await byName.get('space_add_surface')!.execute({ space: 'lab', kind: 'app', owner: '_core/multi', instance: 'm-a', config: { label: 'A' } }, ctx);
    await byName.get('space_add_surface')!.execute({ space: 'lab', kind: 'app', owner: '_core/multi', instance: 'm-b', config: { label: 'B' } }, ctx);
    await byName.get('space_add_surface')!.execute({ space: 'lab', kind: 'module-widget', owner: '_core/multi', widget: 'note', instance: 'note-a' }, ctx);
    await byName.get('space_set_placement')!.execute({ space: 'lab', instance: 'm-a', mode: 'canvas', placement: { position: '0,0', size: '6x3' } }, ctx);
    await byName.get('space_set_placement')!.execute({ space: 'lab', instance: 'm-a', mode: 'tiling', placement: { span: 2, slot: 0 } }, ctx);
    await byName.get('space_set_mode')!.execute({ space: 'lab', mode: 'tiling', focused: 'm-b' }, ctx);
    await byName.get('space_focus')!.execute({ space: 'lab', instance: 'm-a' }, ctx);
    const parsed = JSON.parse(String(await get.execute({ space: 'lab' }, ctx))) as {
      space: { mode: string; focused: string; surfaces: SpaceSurface[]; layout: Record<string, { position?: string; size?: string }> };
    };
    assert.equal(parsed.space.mode, 'tiling');
    assert.equal(parsed.space.focused, 'm-a');
    assert.deepEqual(parsed.space.layout['m-a'], { position: '0,0', size: '6x3' });
    assert.equal(parsed.space.surfaces.find((s) => s.instance === 'm-a')?.placement?.tiling?.span, 2);
    const m1 = parsed.space.surfaces.find((s) => s.instance === 'm-a');
    const m2 = parsed.space.surfaces.find((s) => s.instance === 'm-b');
    assert.deepEqual(m1?.config, { label: 'A' });
    assert.deepEqual(m2?.config, { label: 'B' });
    await byName.get('space_remove_surface')!.execute({ space: 'lab', instance: 'm-a' }, ctx);
    const after = JSON.parse(String(await get.execute({ space: 'lab' }, ctx))) as { space: { surfaces: SpaceSurface[] } };
    assert.ok(!after.space.surfaces.some((s) => s.instance === 'm-a'));
    assert.ok(after.space.surfaces.some((s) => s.instance === 'm-b'));
    await assert.rejects(() => get.execute({ space: 'missing' }, ctx), /not found/);
    await flushVersioning();
  } finally {
    setActiveHost(null);
  }
});

test('OS Item 4 context: active Space instructions arrive exactly once after the Spaces roster', async () => {
  const l2 = tmpL2();
  const store = new SpacesStore(l2);
  store.create('lab', 'The Lab');
  store.upsertWidget('lab', 'notes', 'yaml', 'title: "Notes"\n');
  store.setInstructions('lab', 'Stand watch over the lab.');
  let seen: { role: string; content: string }[] = [];
  const facts = { ttftMs: 10, generationMs: 5, promptTokens: 50, cachedTokens: 0, completionTokens: 7, providerHost: 'test', httpStatus: 200 };
  const chatFn = (async (opts: { messages: { role: string; content: string }[] }) => {
    seen = opts.messages;
    return { content: 'ok', facts, toolCalls: [] } as CallResult;
  }) as never;
  const deps: TurnDeps = {
    cfg: { ...CONFIG_DEFAULTS }, dataDir: l2, chatFn,
    spaceInstructions: (id) => store.instructionsFor(id),
    spacesRoster: () => [{ id: 'lab', title: 'The Lab', icon: 'space_dashboard', widgetCount: 1 }],
    spaceWidgets: () => [{ id: 'notes', kind: 'yaml', title: 'Notes' }],
  };
  const result = await runTurn(deps, { userText: 'hi', spaceId: 'lab', emit: () => {} });
  assert.equal(result.outcome, 'answered');
  const combined = seen.map((m) => m.content).join('\n');
  assert.equal(combined.split('Stand watch over the lab.').length - 1, 1, 'space instructions injected exactly once');
  assert.equal(combined.split('[space: lab]').length - 1, 1, 'space context block exactly once');
  assert.ok(combined.indexOf('[spaces]') >= 0 && combined.indexOf('[spaces]') < combined.indexOf('[space: lab]'), 'roster precedes open Space block');
  const hookSteps = new TrailStore(l2, 500).readAll().flatMap((r) => r.steps).filter((s) => s.kind === 'hook' && s.module === 'core/spaces');
  assert.equal(hookSteps.length, 2, 'spaces roster hook + active space hook');
  assert.equal(hookSteps.filter((s) => s.hook === 'space-instructions' && s.note === 'lab · 1 widgets').length, 1);
  assert.equal(hookSteps.filter((s) => s.hook === 'spaces-roster' && s.note === '1 spaces').length, 1);
});

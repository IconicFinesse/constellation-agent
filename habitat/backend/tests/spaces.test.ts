import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SpacesStore, ensureStarterSpace } from '../src/spaces';
import { listFiles, readFileText } from '../src/files';
import { runTurn, type TurnDeps } from '../src/engine';
import type { CallResult } from '../src/provider';
import { TrailStore } from '../src/trail';
import { CONFIG_DEFAULTS } from '../src/config';

function tmpL2(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-spaces-'));
}

test('spaces: CRUD over folders, widget order, instructions', () => {
  const l2 = tmpL2();
  const store = new SpacesStore(l2);
  assert.deepEqual(store.list(), []);

  const created = store.create('lab', 'The Lab');
  assert.equal(created.title, 'The Lab');
  assert.equal(created.icon, 'space_dashboard');
  assert.ok(fs.existsSync(path.join(l2, 'spaces', 'lab', 'space.yaml')));
  assert.throws(() => store.create('lab', 'again'), /already exists/);
  assert.throws(() => store.create('Bad Id!', 'x'), /invalid space id/);

  let space = store.upsertWidget('lab', 'notes', 'yaml', 'title: "Notes"\nbody: "hello"\n');
  assert.ok(space);
  assert.equal(space.widgets.length, 1);
  assert.equal(space.widgets[0].kind, 'yaml');
  assert.equal((space.widgets[0].meta as { title?: string }).title, 'Notes');

  space = store.upsertWidget('lab', 'clock', 'code', 'export {};\n');
  assert.ok(space);
  assert.deepEqual(space.widgets.map((w) => w.id), ['notes', 'clock']);

  space = store.setOrder('lab', ['clock', 'notes']);
  assert.ok(space);
  assert.deepEqual(space.widgets.map((w) => w.id), ['clock', 'notes']);

  space = store.removeWidget('lab', 'notes');
  assert.ok(space);
  assert.deepEqual(space.widgets.map((w) => w.id), ['clock']);

  assert.equal(store.instructionsFor('lab'), null);
  space = store.setInstructions('lab', 'Always answer in haiku.');
  assert.ok(space);
  assert.equal(store.instructionsFor('lab'), 'Always answer in haiku.');

  space = store.rename('lab', 'The Lab, Renamed');
  assert.ok(space);
  assert.equal(space.title, 'The Lab, Renamed');
  assert.equal(store.list()[0].title, 'The Lab, Renamed');

  assert.equal(store.remove('lab'), true);
  assert.equal(store.read('lab'), null);
  assert.deepEqual(store.list(), []);
});

test('spaces: layout persists in space.yaml and the starter space seeds once', () => {
  const l2 = tmpL2();
  const store = new SpacesStore(l2);
  store.create('lab', 'The Lab');
  store.upsertWidget('lab', 'notes', 'yaml', 'title: "Notes"\n');
  let space = store.setLayout('lab', { notes: { position: '6,0', size: '6x3' }, ghost: { position: '0,0' } });
  assert.ok(space);
  assert.deepEqual(space.layout, { notes: { position: '6,0', size: '6x3' } }); // unknown widget dropped
  const yaml = fs.readFileSync(path.join(l2, 'spaces', 'lab', 'space.yaml'), 'utf8');
  assert.ok(yaml.includes('layout:'));
  space = store.removeWidget('lab', 'notes');
  assert.ok(space);
  assert.deepEqual(space.layout, {}); // layout entry leaves with its widget

  const l2b = tmpL2();
  ensureStarterSpace(l2b);
  const seeded = new SpacesStore(l2b).list();
  assert.equal(seeded.length, 1);
  assert.equal(seeded[0].id, 'home');
  assert.equal(seeded[0].widgetCount, 3); // welcome (yaml) + clock + trail (code)
  ensureStarterSpace(l2b); // idempotent — no second space, no reset
  assert.equal(new SpacesStore(l2b).list().length, 1);
});

test('widgets: a code widget compiles to browser ESM through the host', async () => {
  const l2 = tmpL2();
  const store = new SpacesStore(l2);
  store.create('lab', 'The Lab');
  store.upsertWidget('lab', 'clock', 'code', "import { defineWidget } from 'ca:host';\nexport default defineWidget({ title: 'Clock', mount(el) { el.textContent = 'tick'; } });\n");
  const source = store.widgetSourcePath('lab', 'clock');
  assert.ok(source);
  const { ModuleHost } = await import('../src/modules');
  const host = new ModuleHost({ imageRoot: path.join(l2, 'img-modules'), writableRoot: path.join(l2, 'modules'), l2Dir: l2, cacheDir: path.join(l2, '.module-cache') });
  const out = await host.compileWidget('lab', 'clock', source);
  const compiled = fs.readFileSync(out, 'utf8');
  assert.ok(compiled.includes('defineWidget'));
  assert.ok(!compiled.includes('require('), 'browser ESM, not CommonJS');
  assert.equal(store.widgetSourcePath('lab', 'ghost'), null);
});

test('spaces: instructions ride the transient context and the trail notes it', async () => {
  const l2 = tmpL2();
  const store = new SpacesStore(l2);
  store.create('lab', 'The Lab');
  store.setInstructions('lab', 'Always answer in haiku.');

  let seenMessages: { role: string; content: string }[] = [];
  const facts = { ttftMs: 10, generationMs: 5, promptTokens: 50, cachedTokens: 0, completionTokens: 7, providerHost: 'test', httpStatus: 200 };
  const chatFn = (async (opts: { messages: { role: string; content: string }[] }) => {
    seenMessages = opts.messages;
    return { content: 'a reply', facts, toolCalls: [] } as CallResult;
  }) as never;
  const deps: TurnDeps = {
    cfg: { ...CONFIG_DEFAULTS }, l1Dir: l2, l2Dir: l2, chatFn,
    spaceInstructions: (id) => store.instructionsFor(id),
  };
  const result = await runTurn(deps, { userText: 'hi', spaceId: 'lab', emit: () => {} });
  assert.equal(result.outcome, 'answered');
  const injected = seenMessages.find((m) => m.content.includes('Always answer in haiku.'));
  assert.ok(injected, 'space instructions present in the messages the provider received');
  assert.ok(injected.content.includes('[space: lab]'));

  const records = new TrailStore(l2, 500).readAll();
  const hookSteps = records.flatMap((r) => r.steps).filter((s) => s.kind === 'hook' && s.module === 'core/spaces');
  assert.equal(hookSteps.length, 1);
  assert.equal(hookSteps[0].note, 'lab');
});

test('files: the read surface is confined to the layer', () => {
  const l2 = tmpL2();
  fs.mkdirSync(path.join(l2, 'modules', 'x'), { recursive: true });
  fs.writeFileSync(path.join(l2, 'modules', 'x', 'a.txt'), 'hello');
  fs.writeFileSync(path.join(l2, 'img.png'), Buffer.from([0x89, 0x50, 0x00]));
  
  const root = listFiles(l2, '');
  assert.ok(root && root.entries.some((e) => e.name === 'modules' && e.dir));
  const read = readFileText(l2, 'modules/x/a.txt');
  assert.ok(read && 'content' in read && read.content === 'hello');
  assert.equal(readFileText(l2, '../outside.txt'), null);
  assert.equal(readFileText(l2, 'modules/../../outside.txt'), null);
  assert.equal(listFiles(l2, '..'), null);
  const bin = readFileText(l2, 'img.png');
  assert.ok(bin && 'binary' in bin);
});

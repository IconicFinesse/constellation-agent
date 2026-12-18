// Fidelity 5B — situated context: every turn's transient layer carries
// the spaces roster, the open space's widget roster beside its
// instructions, and a bounded sketch of the home files — trail-noted,
// and never inside the stable prefix (the digest must not move when
// the world does).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { runTurn, type TurnDeps } from '../src/engine';
import { CONFIG_DEFAULTS } from '../src/config';
import { TrailStore } from '../src/trail';
import { homeSketch } from '../src/files';
import type { CallResult } from '../src/provider';

function tmpL2(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-situated-'));
}

const facts = { ttftMs: 10, generationMs: 5, promptTokens: 50, cachedTokens: 0, completionTokens: 7, providerHost: 'test', httpStatus: 200 };

function harness(l2: string, roster: { id: string; title: string; icon: string; widgetCount: number }[]) {
  const seen: { role: string; content: string }[][] = [];
  const chatFn = (async (opts: { messages: { role: string; content: string }[] }) => {
    seen.push(opts.messages);
    return { content: 'a reply', facts, toolCalls: [] } as CallResult;
  }) as never;
  const deps: TurnDeps = {
    cfg: { ...CONFIG_DEFAULTS }, l1Dir: l2, l2Dir: l2, chatFn,
    spaceInstructions: () => 'Stand watch.',
    spacesRoster: () => roster,
    spaceWidgets: () => [{ id: 'clock', kind: 'code', title: 'Clock' }, { id: 'notes', kind: 'yaml', title: 'Field Notes' }],
    homeSketch: () => homeSketch(l2),
  };
  return { deps, seen };
}

test('situated: roster, widget roster, and files sketch ride the turn; the prefix digest holds still', async () => {
  const l2 = tmpL2();
  fs.mkdirSync(path.join(l2, 'memory'), { recursive: true });
  fs.writeFileSync(path.join(l2, 'memory', 'memories.transient.include.md'), '- a fact\n');
  fs.mkdirSync(path.join(l2, '.module-cache', 'junk'), { recursive: true });

  const roster = [
    { id: 'home', title: 'Home', icon: 'space_dashboard', widgetCount: 3 },
    { id: 'lab', title: 'The Lab', icon: 'science', widgetCount: 1 },
  ];
  const { deps, seen } = harness(l2, roster);
  await runTurn(deps, { userText: 'what spaces do I have?', spaceId: 'home', emit: () => {} });
  const joined = seen[0].map((m) => m.content).join('\n');
  assert.ok(joined.includes('[spaces]'), 'roster block present');
  assert.ok(joined.includes('- lab — "The Lab" (icon: science, 1 widget)'));
  assert.ok(joined.includes('[space: home]\nStand watch.\nWidgets on this space:'), 'space block carries instructions + widgets');
  assert.ok(joined.includes('- notes (yaml) — Field Notes'));
  assert.ok(joined.includes('[files]'), 'sketch block present');
  assert.ok(joined.includes('memory/'), 'sketch names the memory tree');
  assert.ok(!joined.includes('.module-cache'), 'machinery stays out of the sketch');

  const hooks = new TrailStore(l2, 500).readAll().flatMap((r) => r.steps).filter((s) => s.kind === 'hook');
  const names = hooks.map((s) => `${s.module}/${s.hook}`);
  assert.ok(names.includes('core/spaces/spaces-roster'));
  assert.ok(names.includes('core/spaces/space-instructions'));
  assert.ok(names.includes('core/files/home-sketch'));
  const spaceNote = hooks.find((s) => s.hook === 'space-instructions');
  assert.ok(spaceNote?.note?.includes('2 widgets'), 'the space note counts the widgets');

  // The world changes; the prefix must not (F4 — transient means transient).
  const grown = [...roster, { id: 'new', title: 'New', icon: 'star', widgetCount: 0 }];
  const h2 = harness(l2, grown);
  await runTurn(h2.deps, { userText: 'again', spaceId: 'home', emit: () => {} });
  const records = new TrailStore(l2, 500).readAll();
  assert.ok(records.length >= 2);
  const digests = new Set(records.map((r) => r.prefixDigest));
  assert.equal(digests.size, 1, 'situated context never touches the stable prefix');
});

test('situated: homeSketch is bounded and skips machinery', () => {
  const l2 = tmpL2();
  for (let i = 0; i < 12; i++) {
    fs.mkdirSync(path.join(l2, 'spaces', `s${i}`), { recursive: true });
  }
  const sketch = homeSketch(l2);
  assert.ok(sketch);
  assert.ok(sketch.text.includes('+4 more'), 'children are capped with a remainder count');
  assert.ok(sketch.entries >= 12);
});

import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runTurn } from '../src/engine';
import { GateBroker } from '../src/gate';
import { CONFIG_DEFAULTS } from '../src/config';
import { TurnEvent } from '../src/types';
import { CallResult } from '../src/provider';

// Phase 2 Step 7 acceptance fix: the window rendered every tool chip as
// "✗ tool" (and every released hold as "✗ denied: tool") because it read
// `name` / `ok` / `decision` fields the backend never emits. The typed
// contract in types.ts is the single source: events carry `tool`,
// `status`, and `approved`. This test pins the emitted shapes so the two
// sides cannot drift apart again silently.

const facts = { ttftMs: 10, generationMs: 5, promptTokens: 50, cachedTokens: 0, completionTokens: 7, providerHost: 'test', httpStatus: 200 };

test('turn events carry the typed contract fields the window renders (tool / status / approved)', async () => {
  const l1 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-l1-'));
  const l2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-l2-'));
  fs.writeFileSync(path.join(l2, 'victim.txt'), 'delete me');

  let call = 0;
  const chatFn = (async () => {
    call += 1;
    if (call === 1) {
      return { content: '', facts, toolCalls: [{ id: 'c1', name: 'file_write', arguments: JSON.stringify({ path: 'note.txt', content: 'hi' }) }] } as CallResult;
    }
    if (call === 2) {
      return { content: '', facts, toolCalls: [{ id: 'c2', name: 'file_delete', arguments: JSON.stringify({ path: 'victim.txt' }) }] } as CallResult;
    }
    return { content: 'done', facts, toolCalls: [] } as CallResult;
  }) as never;

  const gate = new GateBroker();
  const events: TurnEvent[] = [];
  const turn = runTurn(
    { cfg: { ...CONFIG_DEFAULTS }, l1Dir: l1, l2Dir: l2, chatFn, gate },
    { userText: 'write, then delete with my approval', emit: (ev) => events.push(ev) },
  );
  // approve the hold as soon as it parks
  for (let i = 0; i < 200 && gate.list().length === 0; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(gate.list().length, 1);
  gate.decide(gate.list()[0].callId, true);
  const result = await turn;
  assert.equal(result.outcome, 'answered');
  assert.equal(fs.existsSync(path.join(l2, 'victim.txt')), false);

  const start = events.find((e) => e.type === 'dispatch-start');
  assert.ok(start && start.type === 'dispatch-start');
  assert.equal(start.tool, 'file_write');

  const dispatches = events.filter((e) => e.type === 'dispatch');
  assert.equal(dispatches.length, 2);
  for (const d of dispatches) {
    if (d.type !== 'dispatch') continue;
    assert.equal(typeof d.tool, 'string');
    assert.ok(d.status === 'ok' || d.status === 'error');
  }
  assert.equal(dispatches[0].type === 'dispatch' && dispatches[0].tool, 'file_write');
  assert.equal(dispatches[0].type === 'dispatch' && dispatches[0].status, 'ok');
  assert.equal(dispatches[1].type === 'dispatch' && dispatches[1].tool, 'file_delete');
  assert.equal(dispatches[1].type === 'dispatch' && dispatches[1].status, 'ok');

  const hold = events.find((e) => e.type === 'hold');
  assert.ok(hold && hold.type === 'hold');
  assert.equal(hold.tool, 'file_delete');

  const released = events.find((e) => e.type === 'hold-released');
  assert.ok(released && released.type === 'hold-released');
  assert.equal(released.tool, 'file_delete');
  assert.equal(released.approved, true);
  assert.equal(typeof released.waitMs, 'number');
});

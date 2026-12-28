// Latent nits (0.98.0, item 12) — malformed-args tool results, the gate's
// duplicate-callId refusal, the narrowed TurnOutcome vocabulary, and the
// unified DispatchStatus (timeout is a real, typed dispatch status).
import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runTurn } from '../src/engine';
import { dispatchTool, DispatchEvents, DispatchStatus } from '../src/dispatch';
import { GateBroker } from '../src/gate';
import { TOOLS } from '../src/tools';
import type { ToolManifest } from '../src/tools';
import { validateTrailRecord } from '../src/types';
import { TrailStore } from '../src/trail';
import { CONFIG_DEFAULTS } from '../src/config';
import { CallResult } from '../src/provider';
import type { TurnEvent } from '../src/types';

const facts = { ttftMs: 10, generationMs: 20, promptTokens: 100, cachedTokens: 50, completionTokens: 10, providerHost: 'test', httpStatus: 200, finishReason: 'stop', attempts: 1 };

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-nits-'));
}

test('malformed tool arguments answer with a plain result and never reach the tool', async () => {
  const dir = tmpDir();
  let executed = 0;
  const probe: ToolManifest = {
    name: 'probe_nits_malformed', description: 'test-only', parameters: { type: 'object', properties: {} },
    risk: 'safe', timeoutMs: 1000, execute: async () => { executed += 1; return 'ran'; },
  };
  TOOLS.push(probe);
  try {
    let n = 0;
    const chatFn = (async () => {
      n += 1;
      if (n === 1) return { content: '', facts, toolCalls: [{ id: 'c1', name: 'probe_nits_malformed', arguments: '{"path": "a.txt",' }] } as CallResult;
      if (n === 2) return { content: '', facts, toolCalls: [{ id: 'c2', name: 'probe_nits_malformed', arguments: '[1,2,3]' }] } as CallResult;
      return { content: 'noted', facts, toolCalls: [] } as CallResult;
    }) as never;
    const events: TurnEvent[] = [];
    const out = await runTurn({ cfg: { ...CONFIG_DEFAULTS }, dataDir: dir, chatFn }, { userText: 'go', emit: (ev) => events.push(ev) });
    assert.equal(out.outcome, 'answered', 'the turn goes on');
    assert.equal(executed, 0, 'the tool never ran');
    assert.ok(!events.some((e) => e.type === 'dispatch-start' || e.type === 'dispatch'), 'no dispatch events for malformed calls');
    const session = JSON.parse(fs.readFileSync(path.join(dir, 'sessions', `${out.sessionId}.json`), 'utf8'));
    const toolMsgs = session.history.filter((m: { role: string }) => m.role === 'tool');
    assert.equal(toolMsgs.length, 2);
    assert.ok(String(toolMsgs[0].content).startsWith('Arguments were not valid JSON: '), 'parse error is named plainly');
    assert.ok(String(toolMsgs[1].content).includes('the arguments must be a JSON object'), 'a non-object JSON value is the same fault');
    const rec = new TrailStore(dir, 500).readAll().find((r) => r.turnId === out.turnId && r.state === 'finished')!;
    const bad = rec.steps.filter((s) => s.kind === 'dispatch' && s.status === 'error');
    assert.equal(bad.length, 2);
    assert.ok((bad[0].note ?? '').includes('not dispatched'));
  } finally {
    const i = TOOLS.indexOf(probe);
    if (i >= 0) TOOLS.splice(i, 1);
  }
});

test('malformed arguments in a parallel-marked tool stay out of the pool too', async () => {
  const dir = tmpDir();
  let executed = 0;
  const probe: ToolManifest = {
    name: 'probe_nits_parallel', description: 'test-only', parameters: { type: 'object', properties: {} },
    risk: 'safe', parallel: true, timeoutMs: 1000, execute: async () => { executed += 1; return 'ran'; },
  };
  TOOLS.push(probe);
  try {
    let n = 0;
    const chatFn = (async () => {
      n += 1;
      if (n === 1) return { content: '', facts, toolCalls: [{ id: 'c1', name: 'probe_nits_parallel', arguments: 'not json at all' }] } as CallResult;
      return { content: 'ok', facts, toolCalls: [] } as CallResult;
    }) as never;
    const out = await runTurn({ cfg: { ...CONFIG_DEFAULTS }, dataDir: dir, chatFn }, { userText: 'go', emit: () => {} });
    assert.equal(out.outcome, 'answered');
    assert.equal(executed, 0);
  } finally {
    const i = TOOLS.indexOf(probe);
    if (i >= 0) TOOLS.splice(i, 1);
  }
});

test('gate: a callId already waiting is refused, the first hold is untouched', async () => {
  const gate = new GateBroker();
  const hold = { callId: 'dup-1', turnId: 't', sessionId: 's', tool: 'file_delete', args: {}, reason: 'r', createdTs: 1 };
  const first = gate.request(hold);
  await assert.rejects(gate.request({ ...hold, tool: 'other_tool' }), /already waiting/);
  assert.equal(gate.list().length, 1, 'the original hold is still the only waiter');
  assert.equal(gate.list()[0].tool, 'file_delete');
  gate.decide('dup-1', true);
  assert.equal(await first, true, 'the first hold still resolves on its decision');
});

test('TurnOutcome is narrowed to what the engine sets; the validator agrees', () => {
  const base = { turnId: 't', sessionId: 's', state: 'finished', startedTs: 1, endedTs: 2, model: 'm', iterations: 1, prefixDigest: null, steps: [] };
  for (const ok of ['answered', 'error', 'stopped']) {
    assert.equal(validateTrailRecord({ ...base, outcome: ok }), null, `${ok} valid`);
  }
  for (const gone of ['held', 'stalled', 'display-refused', 'bogus']) {
    assert.equal(validateTrailRecord({ ...base, outcome: gone }), 'outcome invalid', `${gone} rejected`);
  }
});

test('dispatch events carry the arguments at start and the output at settle (0.99.0)', async () => {
  const dir = tmpDir();
  const seen: { summary?: string; args?: string; output?: string; status?: DispatchStatus } = {};
  const events: DispatchEvents = {
    onDispatchStart: (_t, _c, summary, argsText) => { seen.summary = summary; seen.args = argsText; },
    onHold: () => {},
    onHoldReleased: () => {},
    onDispatch: (_t, _c, status, _d, output) => { seen.status = status; seen.output = output; },
  };
  const echo: ToolManifest = {
    name: 'probe_nits_echo', description: 'test-only', parameters: { type: 'object', properties: {} },
    risk: 'safe', timeoutMs: 1000, execute: async (a) => `got ${JSON.stringify(a)}`,
  };
  await dispatchTool(echo, 'c1', 't1', 's1', { path: '/l1/AGENTS.md', n: 3 }, { dataDir: dir }, new GateBroker(), events);
  assert.equal(seen.summary, '/l1/AGENTS.md');
  assert.deepEqual(JSON.parse(seen.args!), { path: '/l1/AGENTS.md', n: 3 }, 'the full arguments ride dispatch-start');
  assert.equal(seen.status, 'ok');
  assert.ok(seen.output?.startsWith('got '), 'the outcome text rides dispatch');
});

test('a throwaway probe tool: dispatch-start and dispatch both reach a real turn', async () => {
  const dir = tmpDir();
  const probe: ToolManifest = {
    name: 'probe_nits_turn', description: 'test-only', parameters: { type: 'object', properties: {} },
    risk: 'safe', timeoutMs: 1000, execute: async () => 'probe result text',
  };
  TOOLS.push(probe);
  try {
    let n = 0;
    const chatFn = (async () => {
      n += 1;
      if (n === 1) return { content: '', facts, toolCalls: [{ id: 'c1', name: 'probe_nits_turn', arguments: '{"a":1}' }] } as CallResult;
      return { content: 'done', facts, toolCalls: [] } as CallResult;
    }) as never;
    const events: TurnEvent[] = [];
    const out = await runTurn({ cfg: { ...CONFIG_DEFAULTS }, dataDir: dir, chatFn }, { userText: 'go', emit: (ev) => events.push(ev) });
    assert.equal(out.outcome, 'answered');
    const start = events.find((e) => e.type === 'dispatch-start');
    assert.ok(start && start.type === 'dispatch-start' && start.args === '{"a":1}', 'args on the live event');
    const done = events.find((e) => e.type === 'dispatch');
    assert.ok(done && done.type === 'dispatch' && done.output === 'probe result text', 'output on the live event');
  } finally {
    const i = TOOLS.indexOf(probe);
    if (i >= 0) TOOLS.splice(i, 1);
  }
});

test('dispatch statuses: timeout is a typed status on the event, no cast needed', async () => {
  const dir = tmpDir();
  const seen: DispatchStatus[] = [];
  const events: DispatchEvents = {
    onDispatchStart: () => {},
    onHold: () => {},
    onHoldReleased: () => {},
    onDispatch: (_tool, _callId, status) => seen.push(status),
  };
  const timeoutTool: ToolManifest = {
    name: 'probe_nits_timeout', description: 'test-only', parameters: { type: 'object', properties: {} },
    risk: 'safe', timeoutMs: 20, execute: () => new Promise<string>((resolve) => setTimeout(() => resolve('too late'), 5_000)),
  };
  const out = await dispatchTool(timeoutTool, 'c1', 't1', 's1', {}, { dataDir: dir }, new GateBroker(), events);
  assert.deepEqual(seen, ['timeout']);
  assert.ok(out.resultText.includes('timed out'));
});

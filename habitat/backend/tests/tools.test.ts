import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runTurn } from '../src/engine';
import { CONFIG_DEFAULTS } from '../src/config';
import { TrailStore } from '../src/trail';
import { GateBroker } from '../src/gate';
import { toolByName, resolveInL1, toolManifestDigest } from '../src/tools';
import { CallResult } from '../src/provider';
import { TurnEvent } from '../src/types';

const facts = { ttftMs: 10, generationMs: 5, promptTokens: 50, cachedTokens: 0, completionTokens: 7, providerHost: 'test', httpStatus: 200 };

function tmpL2(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-l2-'));
}

/** Poll until a hold is registered (0.97.0): a fixed sleep raced the async
 *  session writes in the turn prologue — polling is deterministic. */
async function waitForHold(gate: GateBroker, count = 1, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (gate.list().length < count && Date.now() < deadline) await new Promise((r) => setTimeout(r, 5));
}

test('tools are confined to L2: escapes are rejected', async () => {
  const l2 = tmpL2();
  assert.throws(() => resolveInL1(l2, '../secret.txt'));
  assert.throws(() => resolveInL1(l2, '/etc/passwd'.replace('/etc', '..')));
  const write = toolByName('file_write')!;
  await assert.rejects(write.execute({ path: '../escape.txt', content: 'x' }, { dataDir: l2 }));
  assert.equal(fs.existsSync(path.join(l2, '..', 'escape.txt')), false);
});

test('file_write then file_read round-trips inside the workspace', async () => {
  const l2 = tmpL2();
  await toolByName('file_write')!.execute({ path: 'notes/a.txt', content: 'hello' }, { dataDir: l2 });
  const back = await toolByName('file_read')!.execute({ path: 'notes/a.txt' }, { dataDir: l2 });
  assert.equal(back, 'hello');
});

test('a gated delete holds, and a DENY leaves the file standing with the hold in the trail', async () => {
  const l2 = tmpL2();
  fs.writeFileSync(path.join(l2, 'keep.txt'), 'precious');
  const gate = new GateBroker();
  let calls = 0;
  const chatFn = (async () => {
    calls++;
    if (calls === 1) return { content: '', facts, toolCalls: [{ id: 'c1', name: 'file_delete', arguments: JSON.stringify({ path: 'keep.txt' }) }] } as CallResult;
    return { content: 'Understood, leaving it.', facts, toolCalls: [] } as CallResult;
  }) as never;
  const events: TurnEvent[] = [];
  const turn = runTurn(
    { cfg: { ...CONFIG_DEFAULTS }, dataDir: l2, gate, chatFn },
    { userText: 'delete keep.txt', emit: (ev) => events.push(ev) },
  );
  await waitForHold(gate); // hold registered
  const pending = gate.list();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].tool, 'file_delete');
  await new Promise((r) => setTimeout(r, 50)); // the decision lands ≥ 40 ms after the hold registered
  gate.decide('c1', false);
  const result = await turn;
  assert.equal(result.outcome, 'answered');
  assert.equal(fs.existsSync(path.join(l2, 'keep.txt')), true); // denied = not run
  assert.ok(events.some((e) => e.type === 'hold'));
  const hr = events.find((e) => e.type === 'hold-released') as { approved: boolean; waitMs: number } | undefined;
  assert.equal(hr?.approved, false);
  assert.ok((hr?.waitMs ?? 0) >= 40);
  const finished = new TrailStore(l2, 500).readAll().find((r) => r.state === 'finished');
  assert.ok(finished?.steps.some((s) => s.kind === 'hold'));
  assert.ok(finished?.steps.some((s) => s.kind === 'hold-released' && s.status === 'denied'));
});

test('a Stop during a hold does NOT decide it — the turn parks, then ends stopped after the decision (0.92.0)', async () => {
  const l2 = tmpL2();
  fs.writeFileSync(path.join(l2, 'parked.txt'), 'wait for me');
  const gate = new GateBroker();
  const ctl = new AbortController();
  let calls = 0;
  const chatFn = (async (opts: { signal?: AbortSignal }) => {
    calls++;
    if (calls === 1) return { content: '', facts, toolCalls: [{ id: 'c7', name: 'file_delete', arguments: JSON.stringify({ path: 'parked.txt' }) }] } as CallResult;
    // 0.92.0: the post-hold call carries the turn's signal — a Stop ends the turn
    assert.equal(opts.signal, ctl.signal);
    return { content: 'should not get here', facts, toolCalls: [] } as CallResult;
  }) as never;
  const turn = runTurn(
    { cfg: { ...CONFIG_DEFAULTS }, dataDir: l2, gate, chatFn },
    { userText: 'delete parked.txt', signal: ctl.signal, emit: () => {} },
  );
  await waitForHold(gate); // hold registered
  assert.equal(gate.list().length, 1);
  ctl.abort(); // the user pressed Stop (or the tab closed) mid-hold
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(gate.list().length, 1); // still parked — a Stop is not a decision
  assert.equal(fs.existsSync(path.join(l2, 'parked.txt')), true); // and nothing ran
  gate.decide('c7', true);
  const result = await turn;
  assert.equal(result.outcome, 'stopped');
  assert.equal(calls, 1, 'no post-hold model call: the signal was already aborted');
  assert.equal(fs.existsSync(path.join(l2, 'parked.txt')), true, 'the approved delete did not run after the Stop');
  const finished = new TrailStore(l2, 500).readAll().find((r) => r.state === 'finished');
  assert.ok(finished?.steps.some((s) => s.kind === 'dispatch' && s.tool === 'file_delete' && s.status === 'stopped'));
});

test('an APPROVED gated delete runs, and the dispatch lands in the trail', async () => {
  const l2 = tmpL2();
  fs.writeFileSync(path.join(l2, 'gone.txt'), 'bye');
  const gate = new GateBroker();
  let calls = 0;
  const chatFn = (async () => {
    calls++;
    if (calls === 1) return { content: '', facts, toolCalls: [{ id: 'c9', name: 'file_delete', arguments: JSON.stringify({ path: 'gone.txt' }) }] } as CallResult;
    return { content: 'Deleted.', facts, toolCalls: [] } as CallResult;
  }) as never;
  const turn = runTurn(
    { cfg: { ...CONFIG_DEFAULTS }, dataDir: l2, gate, chatFn },
    { userText: 'delete gone.txt', emit: () => {} },
  );
  await waitForHold(gate);
  gate.decide('c9', true);
  const result = await turn;
  assert.equal(result.reply, 'Deleted.');
  assert.equal(fs.existsSync(path.join(l2, 'gone.txt')), false);
  const finished = new TrailStore(l2, 500).readAll().find((r) => r.state === 'finished');
  assert.equal(finished?.iterations, 2);
  assert.ok(finished?.steps.some((s) => s.kind === 'dispatch' && s.tool === 'file_delete' && s.status === 'ok'));
});

test('a safe tool dispatch runs without any hold', async () => {
  const l2 = tmpL2();
  let calls = 0;
  const chatFn = (async () => {
    calls++;
    if (calls === 1) return { content: '', facts, toolCalls: [{ id: 'c2', name: 'file_write', arguments: JSON.stringify({ path: 'x.txt', content: 'data' }) }] } as CallResult;
    return { content: 'Wrote it.', facts, toolCalls: [] } as CallResult;
  }) as never;
  const events: TurnEvent[] = [];
  const result = await runTurn(
    { cfg: { ...CONFIG_DEFAULTS }, dataDir: l2, chatFn },
    { userText: 'write x', emit: (ev) => events.push(ev) },
  );
  assert.equal(result.outcome, 'answered');
  assert.equal(fs.readFileSync(path.join(l2, 'x.txt'), 'utf8'), 'data');
  assert.ok(!events.some((e) => e.type === 'hold'));
  assert.ok(events.some((e) => e.type === 'dispatch'));
});

test('manifest digest is stable and non-empty — it is part of the prefix now', () => {
  const d = toolManifestDigest();
  assert.ok(d.length >= 8);
  assert.equal(d, toolManifestDigest());
});

// Error surfacing (0.91.0, item 5): a failed turn tells the window WHY —
// the turn-end event carries the error message (≤500 chars) alongside the
// outcome, while the trail keeps its own `turn-error` step as before. A
// user stop (aborted) is not an error: outcome stopped, no error field.
import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runTurn } from '../src/engine';
import { TrailStore } from '../src/trail';
import { CONFIG_DEFAULTS } from '../src/config';
import { TurnEvent } from '../src/types';
import { CallResult } from '../src/provider';
import { AbortError } from '../src/errors';

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-err-'));
}

const facts = { ttftMs: 10, generationMs: 5, promptTokens: 50, cachedTokens: 0, completionTokens: 7, providerHost: 'test', httpStatus: 200 };

test('a failing provider puts its message on turn-end; outcome stays error; the trail step is unchanged', async () => {
  const dir = tmpDir();
  const events: TurnEvent[] = [];
  const chatFn = (async () => { throw new Error('provider said 401: invalid api key'); }) as never;
  const result = await runTurn(
    { cfg: { ...CONFIG_DEFAULTS }, dataDir: dir, chatFn },
    { userText: 'hi', emit: (ev) => events.push(ev) },
  );
  assert.equal(result.outcome, 'error');
  const end = events.find((e) => e.type === 'turn-end') as Extract<TurnEvent, { type: 'turn-end' }> | undefined;
  assert.ok(end, 'turn-end emitted');
  assert.equal(end.outcome, 'error');
  assert.equal(end.error, 'provider said 401: invalid api key');
  // the trail still records the turn-error step with the full message
  const trail = new TrailStore(dir, 500).readAll().filter((r) => r.turnId === result.turnId);
  const finished = trail.find((r) => r.state === 'finished');
  assert.equal(finished?.outcome, 'error');
  const step = finished?.steps.find((s) => s.kind === 'turn-error');
  assert.equal(step?.status, 'provider said 401: invalid api key');
});

test('a long provider message is truncated to 500 chars on the event, untruncated on the trail', async () => {
  const dir = tmpDir();
  const long = 'x'.repeat(2000);
  const events: TurnEvent[] = [];
  const chatFn = (async () => { throw new Error(long); }) as never;
  const result = await runTurn(
    { cfg: { ...CONFIG_DEFAULTS }, dataDir: dir, chatFn },
    { userText: 'hi', emit: (ev) => events.push(ev) },
  );
  const end = events.find((e) => e.type === 'turn-end') as Extract<TurnEvent, { type: 'turn-end' }>;
  assert.equal(end.error?.length, 500);
  const finished = new TrailStore(dir, 500).readAll().find((r) => r.turnId === result.turnId && r.state === 'finished');
  assert.equal(finished?.steps.find((s) => s.kind === 'turn-error')?.status?.length, 2000);
});

test('an aborted turn is stopped, not an error — no error text rides turn-end', async () => {
  const dir = tmpDir();
  const events: TurnEvent[] = [];
  const chatFn = (async () => { throw new AbortError('call aborted'); }) as never;
  const result = await runTurn(
    { cfg: { ...CONFIG_DEFAULTS }, dataDir: dir, chatFn },
    { userText: 'hi', emit: (ev) => events.push(ev) },
  );
  assert.equal(result.outcome, 'stopped');
  const end = events.find((e) => e.type === 'turn-end') as Extract<TurnEvent, { type: 'turn-end' }>;
  assert.equal(end.outcome, 'stopped');
  assert.equal('error' in end, false, 'no error field on a stopped turn');
});

test('a successful turn carries no error field', async () => {
  const dir = tmpDir();
  const events: TurnEvent[] = [];
  const chatFn = (async (opts: { onDelta?: (t: string) => void }) => {
    opts.onDelta?.('ok');
    return { content: 'ok', facts, toolCalls: [] } as CallResult;
  }) as never;
  await runTurn(
    { cfg: { ...CONFIG_DEFAULTS }, dataDir: dir, chatFn },
    { userText: 'hi', emit: (ev) => events.push(ev) },
  );
  const end = events.find((e) => e.type === 'turn-end') as Extract<TurnEvent, { type: 'turn-end' }>;
  assert.equal(end.outcome, 'answered');
  assert.equal('error' in end, false);
});

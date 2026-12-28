import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runTurn } from '../src/engine';
import { loadSession } from '../src/sessions';
import { TrailStore } from '../src/trail';
import { CONFIG_DEFAULTS } from '../src/config';
import { TurnEvent } from '../src/types';
import { CallResult } from '../src/provider';
import { AbortError } from '../src/errors';

function tmpDirs(): { l1: string; l2: string } {
  return {
    l1: fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-l1-')),
    l2: fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-l2-')),
  };
}

const facts = { ttftMs: 10, generationMs: 5, promptTokens: 50, cachedTokens: 0, completionTokens: 7, providerHost: 'test', httpStatus: 200 };

function fakeChat(reply: string) {
  return (async (opts: { onDelta?: (t: string) => void }) => {
    opts.onDelta?.(reply);
    return { content: reply, facts, toolCalls: [] } as CallResult;
  }) as never;
}

test('a turn streams events, persists history, and writes a started/finished trail pair', async () => {
  const { l1, l2 } = tmpDirs();
  const events: TurnEvent[] = [];
  const result = await runTurn(
    { cfg: { ...CONFIG_DEFAULTS }, dataDir: l2, chatFn: fakeChat('Hello there.') },
    { userText: 'Hi', emit: (ev) => events.push(ev) },
  );
  assert.equal(result.outcome, 'answered');
  assert.equal(result.reply, 'Hello there.');
  assert.deepEqual(events.map((e) => e.type), ['turn-start', 'assistant-turn', 'assistant-delta', 'turn-end']);
  const session = loadSession(l2, result.sessionId);
  assert.deepEqual(session.history.map((m) => m.role), ['user', 'assistant']);
  const trail = new TrailStore(l2, 500).readAll().filter((r) => r.turnId === result.turnId);
  assert.deepEqual(trail.map((r) => r.state), ['started', 'finished']);
  assert.equal(trail[1].outcome, 'answered');
  assert.equal(trail[1].steps.find((s) => s.kind === 'assistant-turn')?.call?.promptTokens, 50);
  assert.ok(trail[1].prefixDigest);
});

test('a second turn in the same session carries history and keeps the same prefix digest', async () => {
  const { l1, l2 } = tmpDirs();
  let seenMessages: { role: string }[] = [];
  const chatFn = (async (opts: { messages: { role: string }[]; onDelta?: (t: string) => void }) => {
    seenMessages = opts.messages;
    opts.onDelta?.('ok');
    return { content: 'ok', facts, toolCalls: [] } as CallResult;
  }) as never;
  const first = await runTurn({ cfg: { ...CONFIG_DEFAULTS }, dataDir: l2, chatFn }, { userText: 'one', emit: () => {} });
  const second = await runTurn({ cfg: { ...CONFIG_DEFAULTS }, dataDir: l2, chatFn }, { sessionId: first.sessionId, userText: 'two', emit: () => {} });
  // system + [now] hook + user + assistant + user (0.95.0 adds the date hook) — history grew, prefix stayed the prefix
  assert.equal(seenMessages.length, 5);
  const trail = new TrailStore(l2, 500).readAll().filter((r) => r.state === 'finished');
  assert.equal(trail.length, 2);
  assert.equal(trail[0].prefixDigest, trail[1].prefixDigest);
  assert.equal(second.sessionId, first.sessionId);
});

test('a provider error records outcome error, keeps the user message, and invents no reply', async () => {
  const { l1, l2 } = tmpDirs();
  const chatFn = (async () => { throw new Error('provider returned HTTP 500'); }) as never;
  const result = await runTurn(
    { cfg: { ...CONFIG_DEFAULTS }, dataDir: l2, chatFn },
    { userText: 'will fail', emit: () => {} },
  );
  assert.equal(result.outcome, 'error');
  const session = loadSession(l2, result.sessionId);
  assert.deepEqual(session.history.map((m) => m.role), ['user']);
  const finished = new TrailStore(l2, 500).readAll().find((r) => r.state === 'finished');
  assert.equal(finished?.outcome, 'error');
  assert.ok(finished?.steps.some((s) => s.kind === 'turn-error'), 'the trail keeps its turn-error step');
});

test('an aborted call records outcome stopped', async () => {
  const { l1, l2 } = tmpDirs();
  // 0.92.0: a Stop is a typed AbortError — message text is never searched
  const chatFn = (async () => { throw new AbortError('call aborted'); }) as never;
  const result = await runTurn(
    { cfg: { ...CONFIG_DEFAULTS }, dataDir: l2, chatFn },
    { userText: 'stop me', emit: () => {} },
  );
  assert.equal(result.outcome, 'stopped');
});

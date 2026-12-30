// Interrupted streams (0.105.0): a provider stream cut after partial output
// (stall, or a retryable transport failure mid-stream) is continued, not
// failed — the engine keeps what streamed, drops half-received tool calls,
// nudges the model to continue and re-calls, bounded; visible fragments are
// stitched into ONE assistant message. chatFn is faked, plus one end-to-end
// /api/chat SSE test against a stub provider that stalls after a delta.
import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { AddressInfo } from 'net';
import {
  runTurn, STALL_CONTINUATION_NUDGE, STALL_DROPPED_TOOL_NOTE, MAX_STALL_CONTINUATIONS,
} from '../src/engine';
import { CONFIG_DEFAULTS } from '../src/config';
import { CallResult, storeProviderKey } from '../src/provider';
import { AbortError } from '../src/errors';
import { createServer } from '../src/server';
import { TrailStore } from '../src/trail';
import { TurnEvent } from '../src/types';

const facts = { ttftMs: 10, generationMs: 20, promptTokens: 100, cachedTokens: 0, completionTokens: 20, providerHost: 'test', httpStatus: 200, finishReason: 'stop', attempts: 1 };
const interruptedFacts = { ...facts, finishReason: null, promptTokens: null, cachedTokens: null, completionTokens: null };

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-stall-'));
}

interface WireMsg { role: string; content: string; tool_calls?: unknown[] }

test('a stall after a reasoning-only partial nudges and the next call answers', async () => {
  const dir = tmpDir();
  const sent: WireMsg[][] = [];
  const chatFn = (async (opts: { messages: WireMsg[] }) => {
    sent.push(JSON.parse(JSON.stringify(opts.messages)));
    if (sent.length === 1) {
      return { content: '', reasoning: 'very long chain of thought…', toolCalls: [], incomplete: { reason: 'stall', droppedTools: [] }, facts: interruptedFacts } as CallResult;
    }
    return { content: 'Here is the answer.', facts, toolCalls: [] } as CallResult;
  }) as never;
  const events: TurnEvent[] = [];
  const out = await runTurn({ cfg: { ...CONFIG_DEFAULTS }, dataDir: dir, chatFn }, { userText: 'go', emit: (ev) => events.push(ev) });
  assert.equal(out.outcome, 'answered');
  assert.equal(out.reply, 'Here is the answer.');
  assert.equal(sent.length, 2, 'one continuation call');
  assert.ok(sent[1].some((m) => m.role === 'system' && m.content === STALL_CONTINUATION_NUDGE), 'the nudge rides the second wire as a system message');
  assert.ok(!sent[0].some((m) => m.content === STALL_CONTINUATION_NUDGE), 'the first wire has no nudge');
  const session = JSON.parse(fs.readFileSync(path.join(dir, 'sessions', `${out.sessionId}.json`), 'utf8'));
  const assistant = session.history.filter((m: { role: string }) => m.role === 'assistant');
  assert.equal(assistant.length, 1, 'the reasoning-only partial stores no assistant row');
  assert.equal(assistant[0].content, 'Here is the answer.');
  assert.equal(assistant[0].continuationFragment, undefined);
  const rec = new TrailStore(dir, 500).readAll().find((r) => r.turnId === out.turnId && r.state === 'finished')!;
  const turnSteps = rec.steps.filter((s) => s.kind === 'assistant-turn');
  assert.equal(turnSteps.length, 2, 'both calls are on the record');
  assert.match(turnSteps[0].note ?? '', /stream interrupted \(stall\) after partial output/);
  const guard = rec.steps.find((s) => s.kind === 'guard' && (s.note ?? '').includes('stream interrupted after partial output'));
  assert.ok(guard, 'the continuation lands a trail guard step');
  assert.match(guard!.note ?? '', /\(1\/2\)/);
  assert.equal(events.filter((e) => e.type === 'turn-end').length, 1);
  assert.equal(outcomeOf(events), 'answered');
});

test('a stall after visible partial text keeps the fragment and stitches the continuation into one message', async () => {
  const dir = tmpDir();
  const sent: WireMsg[][] = [];
  const chatFn = (async (opts: { messages: WireMsg[] }) => {
    sent.push(JSON.parse(JSON.stringify(opts.messages)));
    if (sent.length === 1) {
      return { content: 'Part one. ', reasoning: 'r1', toolCalls: [], incomplete: { reason: 'transport', droppedTools: [] }, facts: interruptedFacts } as CallResult;
    }
    return { content: 'Part two.', reasoning: 'r2', facts, toolCalls: [] } as CallResult;
  }) as never;
  const out = await runTurn({ cfg: { ...CONFIG_DEFAULTS }, dataDir: dir, chatFn }, { userText: 'go', emit: () => {} });
  assert.equal(out.outcome, 'answered');
  assert.equal(out.reply, 'Part one. Part two.');
  assert.equal(sent.length, 2);
  assert.ok(sent[1].some((m) => m.role === 'system' && m.content === STALL_CONTINUATION_NUDGE), 'the nudge rides the continuation wire');
  const fragIdx = sent[1].findIndex((m) => m.role === 'assistant' && m.content === 'Part one. ');
  assert.ok(fragIdx >= 0, 'the fragment rides the continuation wire');
  assert.equal(fragIdx, sent[1].length - 1, 'the fragment is what the model continues from (last message)');
  assert.equal('continuationFragment' in sent[1][fragIdx], false, 'the marker never crosses the wire');
  const session = JSON.parse(fs.readFileSync(path.join(dir, 'sessions', `${out.sessionId}.json`), 'utf8'));
  const assistant = session.history.filter((m: { role: string }) => m.role === 'assistant');
  assert.equal(assistant.length, 1, 'one stitched assistant message');
  assert.equal(assistant[0].content, 'Part one. Part two.');
  assert.equal(assistant[0].reasoning, 'r1r2');
  assert.equal(assistant[0].continuationFragment, undefined);
  const rec = new TrailStore(dir, 500).readAll().find((r) => r.turnId === out.turnId && r.state === 'finished')!;
  assert.match(rec.steps.filter((s) => s.kind === 'assistant-turn')[0].note ?? '', /stream interrupted \(transport\) after partial output/);
});

test('a stall mid tool-call drops the half call, nudges, and the re-issued call runs', async () => {
  const dir = tmpDir();
  const sent: WireMsg[][] = [];
  const chatFn = (async (opts: { messages: WireMsg[] }) => {
    sent.push(JSON.parse(JSON.stringify(opts.messages)));
    if (sent.length === 1) {
      return { content: '', toolCalls: [], incomplete: { reason: 'stall', droppedTools: ['sleep'] }, facts: interruptedFacts } as CallResult;
    }
    if (sent.length === 2) {
      return { content: '', facts, toolCalls: [{ id: 'tc-sleep', name: 'sleep', arguments: '{"ms":0}' }] } as CallResult;
    }
    return { content: 'done', facts, toolCalls: [] } as CallResult;
  }) as never;
  const out = await runTurn({ cfg: { ...CONFIG_DEFAULTS }, dataDir: dir, chatFn }, { userText: 'go', emit: () => {} });
  assert.equal(out.outcome, 'answered');
  assert.equal(out.reply, 'done');
  assert.equal(sent.length, 3);
  assert.ok(sent[1].some((m) => m.role === 'system' && m.content === STALL_CONTINUATION_NUDGE + STALL_DROPPED_TOOL_NOTE), 'the dropped-tool note rides the nudge');
  const session = JSON.parse(fs.readFileSync(path.join(dir, 'sessions', `${out.sessionId}.json`), 'utf8'));
  const toolMsgs = session.history.filter((m: { role: string }) => m.role === 'tool');
  assert.equal(toolMsgs.length, 1, 'only the re-issued call ran');
  assert.equal(toolMsgs[0].tool_call_id, 'tc-sleep');
  const rec = new TrailStore(dir, 500).readAll().find((r) => r.turnId === out.turnId && r.state === 'finished')!;
  const dispatches = rec.steps.filter((s) => s.kind === 'dispatch');
  assert.equal(dispatches.length, 1, 'the dropped half call never dispatched');
  assert.equal(dispatches[0].tool, 'sleep');
  assert.equal(dispatches[0].status, 'ok');
  assert.match(rec.steps.filter((s) => s.kind === 'assistant-turn')[0].note ?? '', /dropped 1 tool-call fragment\(s\): sleep/);
});

test('the continuation cap ends the turn with an honest error and keeps the visible partial', async () => {
  const dir = tmpDir();
  let calls = 0;
  const chatFn = (async () => {
    calls += 1;
    return { content: 'frag', reasoning: 'thinking…', toolCalls: [], incomplete: { reason: 'stall', droppedTools: [] }, facts: interruptedFacts } as CallResult;
  }) as never;
  const events: TurnEvent[] = [];
  const out = await runTurn({ cfg: { ...CONFIG_DEFAULTS }, dataDir: dir, chatFn }, { userText: 'go', emit: (ev) => events.push(ev) });
  assert.equal(out.outcome, 'error');
  assert.equal(calls, 1 + MAX_STALL_CONTINUATIONS, 'bounded: the first call plus exactly the cap');
  assert.equal(outcomeOf(events), 'error');
  const end = events.find((e) => e.type === 'turn-end');
  assert.match((end as { error: string }).error, /interrupted after partial output \(stall\) and 2 continuation attempts did not complete the reply/);
  const session = JSON.parse(fs.readFileSync(path.join(dir, 'sessions', `${out.sessionId}.json`), 'utf8'));
  const assistant = session.history.filter((m: { role: string }) => m.role === 'assistant');
  assert.equal(assistant.length, MAX_STALL_CONTINUATIONS, 'each streamed fragment is kept on the record');
  assert.ok(assistant.every((m: { content: string }) => m.content === 'frag'));
  assert.equal(session.history.some((m: { continuationFragment?: boolean }) => m.continuationFragment === true), false, 'the marker is cleared on the way out');
  const rec = new TrailStore(dir, 500).readAll().find((r) => r.turnId === out.turnId && r.state === 'finished')!;
  assert.ok(rec.steps.some((s) => s.kind === 'turn-error' && (s.status ?? '').includes('interrupted after partial output')));
  assert.equal(rec.steps.filter((s) => s.kind === 'guard' && (s.note ?? '').includes('stream interrupted')).length, MAX_STALL_CONTINUATIONS);
});

test('a user stop during a continuation ends stopped and clears the fragment marker', async () => {
  const dir = tmpDir();
  let calls = 0;
  const chatFn = (async () => {
    calls += 1;
    if (calls === 1) {
      return { content: 'partial words', toolCalls: [], incomplete: { reason: 'stall', droppedTools: [] }, facts: interruptedFacts } as CallResult;
    }
    throw new AbortError('stopped by user');
  }) as never;
  const out = await runTurn({ cfg: { ...CONFIG_DEFAULTS }, dataDir: dir, chatFn }, { userText: 'go', emit: () => {} });
  assert.equal(out.outcome, 'stopped');
  const session = JSON.parse(fs.readFileSync(path.join(dir, 'sessions', `${out.sessionId}.json`), 'utf8'));
  const assistant = session.history.filter((m: { role: string }) => m.role === 'assistant');
  assert.equal(assistant.length, 1, 'what streamed stays visible');
  assert.equal(assistant[0].content, 'partial words');
  assert.equal(assistant[0].continuationFragment, undefined, 'the marker does not outlive the turn');
});

test('end to end: a stalled stream recovers through the /api/chat SSE', async () => {
  let reqN = 0;
  const provider = http.createServer((req, res) => {
    req.on('data', () => {});
    req.on('end', () => {
      reqN += 1;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (reqN >= 2) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'recovered reply' } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 7 } })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      // First request: stream one reasoning delta then hang until the client aborts.
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning: 'starting to think' } }] })}\n\n`);
    });
  });
  await new Promise<void>((r) => provider.listen(0, '127.0.0.1', r));
  const providerPort = (provider.address() as AddressInfo).port;
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
    providerUrl: `http://127.0.0.1:${providerPort}/v1/chat`, model: 'm', contextWindow: 0, providerStallMs: 250,
  }));
  assert.equal(storeProviderKey(dir, 'test-key-123456'), true);
  const server = createServer(dir);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  try {
    const setup = await fetch(`http://127.0.0.1:${port}/api/auth/setup`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'lock-pw-1234' }),
    });
    const { token } = (await setup.json()) as { token: string };
    const r = await fetch(`http://127.0.0.1:${port}/api/chat`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ message: 'go', sessionId: 's-stall' }),
    });
    assert.equal(r.status, 200, 'the stream opens 200');
    const body = await r.text();
    assert.ok(body.includes('"type":"assistant-reasoning-delta"'), 'the interrupted partial streamed live');
    assert.ok(body.includes('recovered reply'), 'the continuation reply streamed live');
    assert.ok(body.includes('"outcome":"answered"'), 'the turn survived the stall');
    const recs = new TrailStore(dir, 500).readAll().filter((r2) => r2.state === 'finished');
    const turnSteps = recs[recs.length - 1].steps.filter((s) => s.kind === 'assistant-turn');
    assert.equal(turnSteps.length, 2, 'the interrupted call and the continuation are both on the record');
    assert.match(turnSteps[0].note ?? '', /stream interrupted \(stall\) after partial output/);
  } finally {
    server.close();
    server.closeAllConnections?.();
    provider.close();
    provider.closeAllConnections?.();
  }
});

function outcomeOf(events: TurnEvent[]): string | undefined {
  const end = events.find((e) => e.type === 'turn-end');
  return end && end.type === 'turn-end' ? end.outcome : undefined;
}

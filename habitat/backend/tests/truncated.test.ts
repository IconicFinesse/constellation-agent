// Truncated-empty replies (0.100.0): a call that ends finish_reason=length
// with no content and no tool calls spent its whole reply budget inside
// reasoning and is NOT an answer. One continuation nudge, then an honest
// error — never a silently-settled empty reply.
import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { AddressInfo } from 'net';
import { runTurn, LENGTH_CONTINUATION_NUDGE, MAX_LENGTH_CONTINUATIONS } from '../src/engine';
import { CONFIG_DEFAULTS } from '../src/config';
import { CallResult, storeProviderKey } from '../src/provider';
import { createServer } from '../src/server';
import { TrailStore } from '../src/trail';
import { TurnEvent } from '../src/types';

const facts = { ttftMs: 10, generationMs: 20, promptTokens: 100, cachedTokens: 0, completionTokens: 20, providerHost: 'test', httpStatus: 200, finishReason: 'stop', attempts: 1 };
const truncated = { ...facts, finishReason: 'length', completionTokens: 8192 };

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-trunc-'));
}

interface WireMsg { role: string; content: string }

test('finish_reason=length with an empty reply nudges once and recovers', async () => {
  const dir = tmpDir();
  const sent: WireMsg[][] = [];
  const chatFn = (async (opts: { messages: WireMsg[] }) => {
    sent.push(JSON.parse(JSON.stringify(opts.messages)));
    if (sent.length === 1) return { content: '', reasoning: 'very long chain of thought…', facts: truncated, toolCalls: [] } as CallResult;
    return { content: 'Here is the answer.', facts, toolCalls: [] } as CallResult;
  }) as never;
  const events: TurnEvent[] = [];
  const out = await runTurn({ cfg: { ...CONFIG_DEFAULTS }, dataDir: dir, chatFn }, { userText: 'go', emit: (ev) => events.push(ev) });
  assert.equal(out.outcome, 'answered');
  assert.equal(out.reply, 'Here is the answer.');
  assert.equal(sent.length, 2, 'one continuation call');
  assert.ok(sent[1].some((m) => m.role === 'system' && m.content === LENGTH_CONTINUATION_NUDGE), 'the nudge rides the second wire as a system message');
  assert.ok(!sent[0].some((m) => m.content === LENGTH_CONTINUATION_NUDGE), 'the first wire has no nudge');
  const session = JSON.parse(fs.readFileSync(path.join(dir, 'sessions', `${out.sessionId}.json`), 'utf8'));
  const assistant = session.history.filter((m: { role: string }) => m.role === 'assistant');
  assert.equal(assistant.length, 1, 'the empty truncated reply is never stored as an assistant message');
  assert.equal(assistant[0].content, 'Here is the answer.');
  const rec = new TrailStore(dir, 500).readAll().find((r) => r.turnId === out.turnId && r.state === 'finished')!;
  const guardStep = rec.steps.find((s) => s.kind === 'guard' && (s.note ?? '').includes('continuation nudge'));
  assert.ok(guardStep, 'the continuation lands a trail guard step');
  assert.equal(rec.steps.filter((s) => s.kind === 'assistant-turn').length, 2, 'both calls are on the record');
  assert.equal(events.filter((e) => e.type === 'turn-end').length, 1);
});

test('a second empty-truncated call ends the turn with an honest error, not an empty answer', async () => {
  const dir = tmpDir();
  let calls = 0;
  const chatFn = (async () => {
    calls += 1;
    return { content: '', reasoning: 'still thinking…', facts: truncated, toolCalls: [] } as CallResult;
  }) as never;
  const events: TurnEvent[] = [];
  const out = await runTurn({ cfg: { ...CONFIG_DEFAULTS }, dataDir: dir, chatFn }, { userText: 'go', emit: (ev) => events.push(ev) });
  assert.equal(out.outcome, 'error');
  assert.equal(out.reply, '', 'an empty key never stands in for an answer');
  assert.equal(calls, 1 + MAX_LENGTH_CONTINUATIONS, 'exactly one continuation before failing');
  const end = events.find((e) => e.type === 'turn-end');
  assert.ok(end && end.type === 'turn-end' && end.outcome === 'error' && typeof end.error === 'string', 'the window gets the plain reason');
  assert.match((end as { error: string }).error, /reply budget \(8192 tokens\) inside reasoning and produced no answer \(finish_reason=length\)/);
  const session = JSON.parse(fs.readFileSync(path.join(dir, 'sessions', `${out.sessionId}.json`), 'utf8'));
  assert.equal(session.history.filter((m: { role: string }) => m.role === 'assistant').length, 0, 'no empty assistant message on record');
  const rec = new TrailStore(dir, 500).readAll().find((r) => r.turnId === out.turnId && r.state === 'finished')!;
  assert.ok(rec.steps.some((s) => s.kind === 'turn-error' && (s.status ?? '').includes('reasoning')));
});

test('a length finish WITH visible content is still an answer (no continuation, no error)', async () => {
  const dir = tmpDir();
  let calls = 0;
  const chatFn = (async () => {
    calls += 1;
    return { content: 'a partially-truncated but real answer', facts: truncated, toolCalls: [] } as CallResult;
  }) as never;
  const out = await runTurn({ cfg: { ...CONFIG_DEFAULTS }, dataDir: dir, chatFn }, { userText: 'go', emit: () => {} });
  assert.equal(out.outcome, 'answered');
  assert.equal(out.reply, 'a partially-truncated but real answer');
  assert.equal(calls, 1);
});

test('a length finish carrying tool calls dispatches them as usual (not a truncated-empty reply)', async () => {
  const dir = tmpDir();
  let calls = 0;
  const chatFn = (async () => {
    calls += 1;
    if (calls === 1) return { content: '', facts: truncated, toolCalls: [{ id: 'c1', name: 'mystery_tool', arguments: '{}' }] } as CallResult;
    return { content: 'done', facts, toolCalls: [] } as CallResult;
  }) as never;
  const out = await runTurn({ cfg: { ...CONFIG_DEFAULTS }, dataDir: dir, chatFn }, { userText: 'go', emit: () => {} });
  assert.equal(out.outcome, 'answered');
  assert.equal(calls, 2, 'tool-call flow: dispatch, then the answer — no continuation nudge');
});

test('end to end: the /api/chat SSE stream carries the honest error to the window', async () => {
  const provider = http.createServer((req, res) => {
    req.on('data', () => {});
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'length' }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 16384 } })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  await new Promise<void>((r) => provider.listen(0, '127.0.0.1', r));
  const providerPort = (provider.address() as AddressInfo).port;
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ providerUrl: `http://127.0.0.1:${providerPort}/v1/chat`, model: 'm', contextWindow: 0 }));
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
      body: JSON.stringify({ message: 'go', sessionId: 's-trunc' }),
    });
    assert.equal(r.status, 200, 'the stream opens 200');
    const body = await r.text();
    assert.ok(body.includes('"type":"turn-end"'), 'the turn-end event rides the stream');
    assert.ok(body.includes('the model spent its whole reply budget (16384 tokens) inside reasoning and produced no answer (finish_reason=length)'), 'the error text is in the stream');
    assert.ok(body.includes('"outcome":"error"'));
  } finally {
    server.close();
    server.closeAllConnections?.();
    provider.close();
    provider.closeAllConnections?.();
  }
});

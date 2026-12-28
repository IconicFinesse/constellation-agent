import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { loadConfig, readProviderOverride, saveProviderOverride, applyProviderOverride } from '../src/config';
import { applyCompactionMarker, calibratedEstimate, capExcerpt, digestBoundary, elideToolResults } from '../src/compaction';
import { runTurn } from '../src/engine';
import { loadSession, saveSession } from '../src/sessions';
import { streamChat } from '../src/provider';
import type { ChatMessage } from '../src/prefix';
import type { CallResult, WireMessage } from '../src/provider';

// 0.86.0 compaction: the stored history is never rewritten; the wire
// is shaped — elision first, a stored digest second — so a session
// manages its approach to the model's window instead of bricking.

function fixtureDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-compact-'));
}

const GIANT = 'x'.repeat(30_000);

function toolPair(id: string, content: string): ChatMessage[] {
  return [
    { role: 'assistant', content: '', tool_calls: [{ id, type: 'function', function: { name: 'file_read', arguments: JSON.stringify({ path: 'big.txt' }) } }] },
    { role: 'tool', tool_call_id: id, content },
  ];
}

test('contextWindow: seeded default, config.json, and the provider override', () => {
  const dir = fixtureDir();
  assert.equal(loadConfig(dir).contextWindow, 512000, 'D-C-1: the default model\'s verified window');
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ contextWindow: 0 }));
  assert.equal(loadConfig(dir).contextWindow, 0, 'config.json can disable compaction');
  saveProviderOverride(dir, { contextWindow: 256000 });
  assert.equal(readProviderOverride(dir).contextWindow, 256000);
  assert.equal(applyProviderOverride(loadConfig(dir), dir).contextWindow, 256000, 'the override wins');
});

test('elision: big old tool results stub in the wire copy only; the tail and the input are untouched', () => {
  const msgs: ChatMessage[] = [
    { role: 'user', content: 'start' },
    ...toolPair('c1', GIANT),
    ...toolPair('c2', GIANT),
  ];
  for (let i = 0; i < 22; i++) msgs.push({ role: i % 2 ? 'assistant' : 'user', content: `tail ${i}` });
  const before = JSON.stringify(msgs);
  const { messages, elided, freedTokens } = elideToolResults(msgs);
  assert.equal(elided, 2);
  assert.ok(freedTokens > 10_000);
  const stubs = messages.filter((m) => m.role === 'tool');
  assert.ok(stubs.every((m) => m.content.includes('[elided by compaction') && m.content.includes('file_read of big.txt')));
  assert.equal(JSON.stringify(msgs), before, 'the input history is never mutated');
});

test('elision: a big tool result inside the protected tail survives', () => {
  const msgs: ChatMessage[] = [{ role: 'user', content: 'start' }, ...toolPair('c1', GIANT)];
  const { elided } = elideToolResults(msgs);
  assert.equal(elided, 0, 'short history is all tail');
});

test('the digest marker overlays the covered span; the record beneath is untouched', () => {
  const history: ChatMessage[] = [
    { role: 'user', content: 'one' }, { role: 'assistant', content: 'two' },
    { role: 'user', content: 'three' }, { role: 'assistant', content: 'four' },
  ];
  const wire = applyCompactionMarker(history, { digest: 'THE SUMMARY', coversUntil: 2, createdAt: 1 });
  assert.equal(wire.length, 3);
  assert.equal(wire[0].role, 'system');
  assert.ok(wire[0].content.includes('[compacted history]') && wire[0].content.includes('THE SUMMARY'));
  assert.equal(wire[1].content, 'three');
  assert.equal(history.length, 4, 'stored history unchanged');
  assert.equal(applyCompactionMarker(history, null), history, 'no marker, no overlay');
});

test('the digest boundary backs up to a user message; calibration learns the estimator bias', () => {
  const msgs: ChatMessage[] = [];
  for (let i = 0; i < 30; i++) msgs.push({ role: i % 2 ? 'assistant' : 'user', content: `m${i}` });
  msgs[11] = { role: 'assistant', content: 'not a boundary' };
  const k = digestBoundary(msgs, 20);
  assert.equal(msgs[k].role, 'user', 'the tail starts at a clean turn boundary');
  assert.ok(k <= 10);
  assert.equal(digestBoundary(msgs.slice(0, 10), 20), 0, 'nothing digestible when the tail covers all');
  assert.equal(calibratedEstimate(1000, { lastPromptTokens: 1300, lastPromptEstimate: 1000 }), 1300, 'the provider figure calibrates');
  assert.equal(calibratedEstimate(1000, {}), 1000, 'no anchor, raw estimate');
  const capped = capExcerpt('a'.repeat(100) + 'b'.repeat(100), 100);
  assert.ok(capped.length < 230 && capped.includes('omitted from this digest input'));
});

const FACTS = { ttftMs: null, generationMs: null, promptTokens: 1234, cachedTokens: null, completionTokens: 5, providerHost: 'stub', httpStatus: 200 };

test('engine: elision fires end-to-end — wire stubbed, record intact, calibration persisted, trail notes it', async () => {
  const dir = fixtureDir();
  const history: ChatMessage[] = [{ role: 'user', content: 'start' }, ...toolPair('c1', GIANT), ...toolPair('c2', GIANT), ...toolPair('c3', GIANT)];
  for (let i = 0; i < 22; i++) history.push({ role: i % 2 ? 'assistant' : 'user', content: `tail ${i}` });
  saveSession(dir, { id: 's-elide', createdTs: 1, history });
  const cfg = loadConfig(dir);
  cfg.contextWindow = 20_000;
  const calls: { messages: WireMessage[]; tools?: unknown[] }[] = [];
  const chatFn = async (opts: { messages: WireMessage[]; tools?: unknown[] }): Promise<CallResult> => {
    calls.push(opts);
    return { content: 'done', toolCalls: [], facts: FACTS };
  };
  const res = await runTurn({ cfg, dataDir: dir, chatFn }, { sessionId: 's-elide', userText: 'go', emit: () => {} });
  assert.equal(res.outcome, 'answered');
  assert.equal(calls.length, 1, 'elision alone sufficed — no digest call');
  const wireText = calls[0].messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n');
  assert.ok(wireText.includes('[elided by compaction'), 'the wire carries stubs');
  assert.ok(!wireText.includes(GIANT.slice(0, 100)) || wireText.split(GIANT.slice(0, 100)).length <= 1, 'the giant text is not on the wire');
  const stored = loadSession(dir, 's-elide');
  assert.ok(stored.history.some((m) => m.content === GIANT), 'the stored history keeps the full results');
  assert.equal(stored.lastPromptTokens, 1234, 'the provider figure is persisted for calibration');
  const trail = fs.readFileSync(path.join(dir, 'engine-log', 'turns.jsonl'), 'utf8');
  assert.ok(trail.includes('core/compaction') && trail.includes('elided 3 tool results'), 'the trail notes the elision');
});

test('engine: when elision cannot save it, a digest is stored and reused', async () => {
  const dir = fixtureDir();
  const history: ChatMessage[] = [];
  for (let i = 0; i < 10; i++) history.push({ role: i % 2 ? 'assistant' : 'user', content: `big ${i} ` + 'y'.repeat(20_000) });
  for (let i = 0; i < 20; i++) history.push({ role: i % 2 ? 'assistant' : 'user', content: `tail ${i}` });
  saveSession(dir, { id: 's-digest', createdTs: 1, history });
  const cfg = loadConfig(dir);
  cfg.contextWindow = 20_000;
  let digestCalls = 0;
  const mains: WireMessage[][] = [];
  const chatFn = async (opts: { messages: WireMessage[]; tools?: unknown[] }): Promise<CallResult> => {
    if (!opts.tools || opts.tools.length === 0) { digestCalls++; return { content: 'THE DIGEST', toolCalls: [], facts: FACTS }; }
    mains.push(opts.messages);
    return { content: 'done', toolCalls: [], facts: FACTS };
  };
  await runTurn({ cfg, dataDir: dir, chatFn }, { sessionId: 's-digest', userText: 'go', emit: () => {} });
  assert.equal(digestCalls, 1, 'one digest call');
  const stored = loadSession(dir, 's-digest');
  assert.equal(stored.compactions?.length, 1, 'the marker is stored');
  assert.ok((stored.compactions?.[0].coversUntil ?? 0) > 0);
  assert.ok(stored.history.some((m) => m.content.includes('y'.repeat(20_000))), 'the full record remains beneath the marker');
  const first = mains[0][1];
  assert.ok(typeof first.content === 'string' && first.content.includes('[compacted history]') && first.content.includes('THE DIGEST'), 'the wire opens with the digest');
  await runTurn({ cfg, dataDir: dir, chatFn }, { sessionId: 's-digest', userText: 'again', emit: () => {} });
  assert.equal(digestCalls, 1, 'the stored digest is reused, not rebuilt');
});

test('provider errors carry the response body, truncated', async () => {
  const dir = fixtureDir();
  fs.mkdirSync(path.join(dir, '.service'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.service', 'provider.json'), JSON.stringify({ apiKey: 'test-key-1234' }));
  const fakeFetch = async (): Promise<unknown> => ({
    ok: false, status: 400, body: null,
    text: async () => JSON.stringify({ error: { message: 'context length exceeded: 545000 > 512000' } }),
  });
  await assert.rejects(
    streamChat({ url: 'https://provider.example/v1/chat', model: 'm', messages: [], dataDir: dir }, fakeFetch as typeof fetch),
    /HTTP 400: .*context length exceeded/,
  );
});

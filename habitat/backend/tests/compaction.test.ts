import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { loadConfig, readProviderOverride, saveProviderOverride, applyProviderOverride } from '../src/config';
import { applyCompactionMarker, calibratedEstimate, capExcerpt, digestBoundary, elideLargestInTail, elideToolResults, splitForDigest, tailStart, wireTokens } from '../src/compaction';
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
  assert.equal(digestCalls, 2, 'the 200k-char digest span takes two chunked calls (0.90.0)');
  const stored = loadSession(dir, 's-digest');
  assert.equal(stored.compactions?.length, 1, 'the marker is stored');
  assert.ok((stored.compactions?.[0].coversUntil ?? 0) > 0);
  assert.ok(stored.history.some((m) => m.content.includes('y'.repeat(20_000))), 'the full record remains beneath the marker');
  const first = mains[0].find((m) => typeof m.content === 'string' && m.content.includes('[compacted history]'));
  assert.ok(first && typeof first.content === 'string' && first.content.includes('[compacted history]') && first.content.includes('THE DIGEST'), 'the wire opens with the digest');
  await runTurn({ cfg, dataDir: dir, chatFn }, { sessionId: 's-digest', userText: 'again', emit: () => {} });
  assert.equal(digestCalls, 2, 'the stored digest is reused, not rebuilt');
});

test('tail budget (0.90.0): token-budgeted tail keeps the 8-message floor and lands on a user boundary', () => {
  const huge = 'x'.repeat(200_000); // ~50k tokens each
  const msgs: ChatMessage[] = [];
  for (let i = 0; i < 10; i++) msgs.push({ role: i % 2 ? 'assistant' : 'user', content: `m${i}` });
  for (let i = 0; i < 5; i++) msgs.push({ role: 'tool', tool_call_id: `t${i}`, content: huge });
  const k = tailStart(msgs, 512_000);
  assert.equal(msgs[k].role, 'user', 'the tail starts at a clean turn boundary');
  assert.equal(k, 6, 'the budget is spent on the last 5 giants — the tail is the 8-message floor plus the user boundary, not the old last-20');
  assert.ok(msgs.length - k < 20);
  assert.equal(tailStart(msgs.slice(0, 5), 512_000), 0, 'a short history is all tail');
  const many: ChatMessage[] = Array.from({ length: 30 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `small ${i}` }));
  assert.equal(tailStart(many, 512_000), 0, 'tiny messages fill the budget all the way back');
});

test('elision inside the tail (0.90.0): biggest first, never the last 8 messages', () => {
  const med = 'y'.repeat(60_000); // ~15k tokens
  const huge = 'z'.repeat(120_000); // ~30k tokens
  const msgs: ChatMessage[] = [
    { role: 'user', content: 'q' },
    ...toolPair('a', med),
    ...toolPair('b', huge),
  ];
  for (let i = 0; i < 8; i++) msgs.push({ role: i % 2 ? 'assistant' : 'user', content: `floor ${i}` });
  const res = elideLargestInTail(msgs, { floor: 8, stillOver: (m) => wireTokens(m, 0) > 20_000 });
  assert.equal(res.elided, 1, 'one elision gets under budget');
  assert.ok(String(res.messages[4].content).startsWith('[elided by compaction'), 'the largest (b) went first');
  assert.equal(res.messages[2].content, med, 'the smaller one survives');
  assert.deepEqual(
    res.messages.slice(msgs.length - 8).map((m) => m.content),
    msgs.slice(msgs.length - 8).map((m) => m.content),
    'the verbatim floor is untouched',
  );
  const all = elideLargestInTail(msgs, { floor: 8 });
  assert.equal(all.elided, 2, 'without a stillOver predicate every candidate above the floor elides');
});

test('splitForDigest chunks on message boundaries at 160k chars', () => {
  const big = (i: number): ChatMessage => ({ role: 'user', content: `msg ${i} ` + 'w'.repeat(50_000) });
  const chunks = splitForDigest([big(1), big(2), big(3), big(4)]);
  assert.equal(chunks.length, 2);
  assert.equal(chunks[0].length, 3, '3 × ~50k chars fit, the 4th starts a new chunk');
  assert.equal(chunks[1].length, 1);
  assert.equal(splitForDigest([big(1)]).length, 1, 'a small span is one chunk');
});

test('engine (0.90.0): a digest span over 160k chars digests in chained chunks; one marker; call facts on the trail step', async () => {
  const dir = fixtureDir();
  const history: ChatMessage[] = [];
  for (let i = 0; i < 12; i++) history.push({ role: i % 2 ? 'assistant' : 'user', content: `big ${i} ` + 'y'.repeat(20_000) });
  for (let i = 0; i < 20; i++) history.push({ role: i % 2 ? 'assistant' : 'user', content: `tail ${i}` });
  saveSession(dir, { id: 's-chunk', createdTs: 1, history });
  const cfg = loadConfig(dir);
  cfg.contextWindow = 20_000;
  cfg.compactionThresholdRatio = 0.5;
  const digestInputs: string[] = [];
  const mains: WireMessage[][] = [];
  const chatFn = async (opts: { messages: WireMessage[]; tools?: unknown[] }): Promise<CallResult> => {
    if (Array.isArray(opts.tools) && opts.tools.length === 0) {
      const user = opts.messages.find((m) => m.role === 'user');
      digestInputs.push(typeof user?.content === 'string' ? user.content : '');
      return { content: `DIGEST-${digestInputs.length}`, toolCalls: [], facts: FACTS };
    }
    mains.push(opts.messages);
    return { content: 'done', toolCalls: [], facts: FACTS };
  };
  await runTurn({ cfg, dataDir: dir, chatFn }, { sessionId: 's-chunk', userText: 'go', emit: () => {} });
  assert.equal(digestInputs.length, 2, 'two chunks, two digest calls');
  assert.ok(!digestInputs[0].includes('DIGEST-'));
  assert.ok(digestInputs[1].includes('DIGEST-1'), 'the second chunk repeats the running digest');
  const stored = loadSession(dir, 's-chunk');
  assert.equal(stored.compactions?.length, 1, 'one marker at the end');
  assert.equal(stored.compactions?.[0].digest, 'DIGEST-2');
  assert.ok(mains[0].some((m) => typeof m.content === 'string' && m.content.includes('DIGEST-2')), 'the wire opens with the final digest');
  const trail = fs.readFileSync(path.join(dir, 'engine-log', 'turns.jsonl'), 'utf8');
  assert.ok(trail.includes('"hook":"digest"'), 'the digest step is on the trail');
  assert.ok(trail.includes('2 chunks'), 'the note records the chunk count');
  assert.ok(trail.includes('"promptTokens":1234'), 'the digest call facts are recorded on the step');
});

test('engine (0.90.0): compactionThresholdRatio is honoured — 0.5 triggers elision, 0.85 leaves the prompt alone', async () => {
  const run = async (ratio: number): Promise<string> => {
    const dir = fixtureDir();
    const history: ChatMessage[] = [{ role: 'user', content: 'start' }, ...toolPair('c1', 'x'.repeat(40_000))];
    for (let i = 0; i < 20; i++) history.push({ role: i % 2 === 0 ? 'user' : 'assistant', content: `m${i}` });
    saveSession(dir, { id: 's-ratio', createdTs: 1, history });
    const cfg = loadConfig(dir);
    cfg.contextWindow = 20_000;
    cfg.compactionThresholdRatio = ratio;
    const seen: WireMessage[][] = [];
    const chatFn = async (opts: { messages: WireMessage[] }): Promise<CallResult> => {
      seen.push(opts.messages);
      return { content: 'done', toolCalls: [], facts: FACTS };
    };
    await runTurn({ cfg, dataDir: dir, chatFn }, { sessionId: 's-ratio', userText: 'go', emit: () => {} });
    return seen[0].map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n');
  };
  const hot = await run(0.5);
  assert.ok(hot.includes('[elided by compaction'), '0.5 triggers elision of the old giant');
  const calm = await run(0.85);
  assert.ok(!calm.includes('[elided by compaction'), '0.85 leaves it alone');
  assert.ok(calm.includes('x'.repeat(100)), 'the giant is still on the wire at 0.85');
});

test('compactionThresholdRatio: default 0.85, config.json honoured, out-of-range ignored', () => {
  const dir = fixtureDir();
  assert.equal(loadConfig(dir).compactionThresholdRatio, 0.85);
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ compactionThresholdRatio: 0.5 }));
  assert.equal(loadConfig(dir).compactionThresholdRatio, 0.5);
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ compactionThresholdRatio: 1.5 }));
  assert.equal(loadConfig(dir).compactionThresholdRatio, 0.85, 'a ratio outside (0,1) is ignored');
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

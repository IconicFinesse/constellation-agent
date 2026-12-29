import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { loadConfig, readProviderOverride, saveProviderOverride, applyProviderOverride } from '../src/config';
import { applyCompactionMarker, calibratedEstimate, capExcerpt, digestBoundary, elideLargestInTail, elideToolResults, splitForDigest, tailStart, wireTokens } from '../src/compaction';
import { runTurn } from '../src/engine';
import { getPreparedCompactor, stateForExtractor } from '../src/compactor';
import { TrailStore } from '../src/trail';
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
  const history: ChatMessage[] = [{ role: 'user', content: 'start' }, ...toolPair('c1', GIANT), ...toolPair('c2', GIANT), ...toolPair('c3', GIANT), ...toolPair('c4', GIANT), ...toolPair('c5', GIANT)];
  for (let i = 0; i < 22; i++) history.push({ role: i % 2 ? 'assistant' : 'user', content: `tail ${i}` });
  saveSession(dir, { id: 's-elide', createdTs: 1, history });
  const cfg = loadConfig(dir);
  cfg.contextWindow = 20_000;
  cfg.compactionThresholdRatio = 0.5; // triggers elision; any background candidate never blocks the turn
  cfg.compactionPrepareRatio = 0.9;
  const calls: { messages: WireMessage[]; tools?: unknown[] }[] = [];
  let extractorCalls = 0;
  const chatFn = async (opts: { messages: WireMessage[]; tools?: unknown[] }): Promise<CallResult> => {
    if (!opts.tools || opts.tools.length === 0) {
      extractorCalls++;
      return { content: '{"add":[],"transition":[]}', toolCalls: [], facts: FACTS };
    }
    calls.push(opts);
    return { content: 'done', toolCalls: [], facts: FACTS };
  };
  const res = await runTurn({ cfg, dataDir: dir, chatFn }, { sessionId: 's-elide', userText: 'go', emit: () => {} });
  assert.equal(res.outcome, 'answered');
  assert.equal(calls.length, 1, 'elision alone sufficed — one main call and no prose digest');
  assert.equal(extractorCalls <= 1, true, 'background preparation, if started, runs once and is never awaited');
  const wireText = calls[0].messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n');
  assert.ok(wireText.includes('[elided by compaction'), 'the wire carries stubs');
  assert.ok(wireText.includes('thread_search') && wireText.includes('thread_read'), 'the stub names both retrieval tools');
  assert.ok(wireText.includes('call ID "c1"'), 'the stub carries the original tool-call ID');
  assert.ok(!wireText.includes(GIANT.slice(0, 100)), 'the giant text is not on the wire');
  const stored = loadSession(dir, 's-elide');
  assert.ok(stored.history.some((m) => m.content === GIANT), 'the stored history keeps the full results');
  assert.equal(stored.lastPromptTokens, 1234, 'the provider figure is persisted for calibration');
  const trail = fs.readFileSync(path.join(dir, 'engine-log', 'turns.jsonl'), 'utf8');
  assert.ok(trail.includes('core/compaction') && trail.includes('"hook":"elide"') && trail.includes('tool result'), 'the trail notes the elision');
});

test('engine: no fresh prose digest exists — a typed candidate is prepared, never awaited by the turn', async () => {
  const dir = fixtureDir();
  const history: ChatMessage[] = [];
  for (let i = 0; i < 10; i++) history.push({ role: i % 2 ? 'assistant' : 'user', content: `big ${i} ` + 'y'.repeat(20_000) });
  for (let i = 0; i < 20; i++) history.push({ role: i % 2 ? 'assistant' : 'user', content: `tail ${i}` });
  saveSession(dir, { id: 's-typed-wait', createdTs: 1, history });
  const cfg = loadConfig(dir);
  cfg.contextWindow = 40_000;
  cfg.compactionThresholdRatio = 0.85;
  cfg.compactionPrepareRatio = 0.70;
  let resolveExtraction!: (value: CallResult) => void;
  const extraction = new Promise<CallResult>((resolve) => { resolveExtraction = resolve; });
  const mains: WireMessage[][] = [];
  let extractionCalls = 0;
  const chatFn = async (opts: { messages: WireMessage[]; tools?: unknown[] }): Promise<CallResult> => {
    if (!opts.tools || opts.tools.length === 0) {
      extractionCalls++;
      return extraction;
    }
    mains.push(opts.messages);
    return { content: 'done', toolCalls: [], facts: { ...FACTS, promptTokens: null, cachedTokens: null } };
  };
  const out = await runTurn({ cfg, dataDir: dir, chatFn }, { sessionId: 's-typed-wait', userText: 'go', emit: () => {} });
  assert.equal(out.outcome, 'answered', 'the main turn completes while extraction is still pending');
  assert.equal(mains.length, 1);
  assert.equal(extractionCalls, 1);
  assert.ok(!mains[0].some((m) => typeof m.content === 'string' && m.content.includes('[compacted history]')), 'an unready candidate is never materialized');
  const beforeResolve = loadSession(dir, 's-typed-wait');
  assert.equal(beforeResolve.compactions, undefined, 'no marker is written before extraction is accepted');
  resolveExtraction({
    content: JSON.stringify({ add: [{ kind: 'decision', text: 'Keep the raw record.', sources: ['m:1'] }], transition: [] }),
    toolCalls: [], facts: FACTS,
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(loadSession(dir, 's-typed-wait').compactions, undefined, 'a ready candidate still waits for the 0.85 publication point');
  assert.ok(loadSession(dir, 's-typed-wait').history.some((m) => m.content.includes('y'.repeat(20_000))), 'raw history remains beneath it');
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

test('engine (0.102.0): a span over 160k chars extracts in sequential typed chunks against one working state', async () => {
  const dir = fixtureDir();
  const history: ChatMessage[] = [];
  for (let i = 0; i < 12; i++) history.push({ role: i % 2 ? 'assistant' : 'user', content: `big ${i} ` + 'y'.repeat(20_000) });
  for (let i = 0; i < 20; i++) history.push({ role: i % 2 ? 'assistant' : 'user', content: `tail ${i}` });
  const session = { id: 's-chunk', createdTs: 1, history };
  saveSession(dir, session);
  const cfg = loadConfig(dir);
  const inputs: { current_state: { revision: number; records: { id: string }[] }; new_messages: { id: string }[] }[] = [];
  const chatFn = async (opts: { messages: WireMessage[]; tools?: unknown[] }): Promise<CallResult> => {
    const user = opts.messages.find((m) => m.role === 'user');
    const envelope = JSON.parse(typeof user?.content === 'string' ? user.content : '{}') as typeof inputs[number];
    inputs.push(envelope);
    if (inputs.length === 1) {
      return { content: JSON.stringify({ add: [{ kind: 'open_thread', text: 'Verify the chunked extraction.', sources: [envelope.new_messages[0].id] }], transition: [] }), toolCalls: [], facts: FACTS };
    }
    assert.ok(envelope.current_state.records.some((r) => r.id === 'r1'), 'the later chunk sees the earlier accepted record');
    return { content: JSON.stringify({
      add: [{ kind: 'fact', text: 'Chunk two added this fact.', sources: [envelope.new_messages[0].id] }],
      transition: [{ id: 'r1', status: 'resolved', sources: [envelope.new_messages[0].id] }],
    }), toolCalls: [], facts: FACTS };
  };
  const result = await getPreparedCompactor().compactNow({ cfg, dataDir: dir, chatFn: chatFn as never, session, boundary: 10 });
  assert.equal(inputs.length, 2, 'two chunks, two sequential extractor calls');
  assert.ok(!inputs[0].current_state.records.some((r) => r.id === 'r1'));
  assert.equal(result.marker.state?.records[0].status, 'resolved');
  assert.equal(result.marker.state?.records[1].id, 'r2');
  assert.equal(result.marker.state?.revision, 2, 'each accepted chunk advances the reducer once');
  const reviewable = stateForExtractor(result.marker.state!);
  assert.equal(reviewable.revision, 2);
  assert.deepEqual((reviewable.records as { id: string }[]).map((r) => r.id), ['r2'], 'resolved records stay stored but are absent from the extractor reviewable state');
  assert.equal(loadSession(dir, 's-chunk').compactions?.length, 1, 'one typed marker at the end');
  const trail = new TrailStore(dir, cfg.trailRingSize).readAll().filter((r) => r.turnId.startsWith('compact-'));
  assert.equal(trail.length, 2, 'one started/finished standalone compaction pair');
  const finished = trail.find((r) => r.state === 'finished')!;
  assert.equal(finished.iterations, 2);
  assert.equal(finished.tokens, 2 * (FACTS.promptTokens + FACTS.completionTokens), 'the standalone finished record totals prompt plus completion tokens across calls');
  assert.equal(finished.steps.filter((s) => s.kind === 'assistant-turn').length, 2);
  assert.ok(finished.steps.every((s) => s.kind !== 'assistant-turn' || s.call?.promptTokens === 1234), 'every extractor call carries provider facts');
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
    const chatFn = async (opts: { messages: WireMessage[]; tools?: unknown[] }): Promise<CallResult> => {
      if (!opts.tools || opts.tools.length === 0) return { content: '{"add":[],"transition":[]}', toolCalls: [], facts: FACTS };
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

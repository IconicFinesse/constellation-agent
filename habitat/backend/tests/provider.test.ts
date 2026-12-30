// Provider transport hardening (0.88.0): retries with backoff, stall
// detection, Retry-After, finish_reason capture, max_tokens/temperature on
// the request body. Stall budget + interrupted streams (0.105.0): the stall
// budget is adaptive per call (deriveStallMs) and a retryable failure after
// deltas were streamed returns the partial reply marked `incomplete` instead
// of throwing — the engine continues it. fetch is stubbed.
import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  streamChat, storeProviderKey, deriveStallMs, reasoningStallFloorMs,
  STALL_BASE_MS, STALL_REASONING_FLOOR_MS,
} from '../src/provider';
import { loadConfig, CONFIG_DEFAULTS } from '../src/config';
import { runTurn } from '../src/engine';
import { TrailStore } from '../src/trail';

function fixture(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-prov-'));
  assert.equal(storeProviderKey(dir, 'test-key-123456'), true);
  return dir;
}

function sse(frames: string[], headers: Record<string, string> = {}): Response {
  const enc = new TextEncoder();
  return new Response(new ReadableStream<Uint8Array>({
    start(c) { for (const f of frames) c.enqueue(enc.encode(f)); c.close(); },
  }), { status: 200, headers: { 'Content-Type': 'text/event-stream', ...headers } });
}

const frame = (obj: unknown): string => `data: ${JSON.stringify(obj)}\n\n`;
const fast = { retryBaseMs: 1, retryMaxMs: 5, stallMs: 5_000 };

test('a 429 retries and succeeds; attempts + finish_reason land in the facts', async () => {
  const dir = fixture();
  let calls = 0;
  const fakeFetch = (async () => {
    calls += 1;
    if (calls === 1) return new Response('{"error":"rate limited"}', { status: 429, headers: { 'retry-after': '0' } });
    return sse([frame({ choices: [{ delta: { content: 'hi' }, finish_reason: 'stop' }] }), 'data: [DONE]\n\n']);
  }) as unknown as typeof fetch;
  const result = await streamChat({ url: 'https://provider.example/v1/chat', model: 'm', messages: [], dataDir: dir, ...fast }, fakeFetch);
  assert.equal(calls, 2);
  assert.equal(result.content, 'hi');
  assert.equal(result.facts.attempts, 2);
  assert.equal(result.facts.finishReason, 'stop');
});

test('a 400 is not retried and the provider body rides the error', async () => {
  const dir = fixture();
  let calls = 0;
  const fakeFetch = (async () => {
    calls += 1;
    return new Response('{"error":{"message":"bad request detail"}}', { status: 400 });
  }) as unknown as typeof fetch;
  await assert.rejects(
    streamChat({ url: 'https://provider.example/v1/chat', model: 'm', messages: [], dataDir: dir, ...fast }, fakeFetch),
    /HTTP 400: .*bad request detail/,
  );
  assert.equal(calls, 1);
});

test('a stream that goes silent is aborted at providerStallMs, retried, and succeeds', async () => {
  const dir = fixture();
  let calls = 0;
  let cancelled = false;
  const fakeFetch = (async () => {
    calls += 1;
    if (calls === 1) {
      const enc = new TextEncoder();
      // A non-content frame, then silence: nothing was shown to the client,
      // so a retry cannot duplicate text.
      const body = new ReadableStream<Uint8Array>({
        start(c) { c.enqueue(enc.encode(frame({ choices: [{ delta: { role: 'assistant' } }] }))); },
        cancel() { cancelled = true; },
      });
      return new Response(body, { status: 200 });
    }
    return sse([frame({ choices: [{ delta: { content: 'full answer' }, finish_reason: 'stop' }] })]);
  }) as unknown as typeof fetch;
  const result = await streamChat(
    { url: 'https://provider.example/v1/chat', model: 'm', messages: [], dataDir: dir, retryBaseMs: 1, retryMaxMs: 5, stallMs: 40 },
    fakeFetch,
  );
  assert.equal(calls, 2);
  assert.equal(cancelled, true, 'the stalled reader is released');
  assert.equal(result.content, 'full answer');
  assert.equal(result.facts.attempts, 2);
});

test('a failure after a delta was streamed returns the partial reply marked incomplete, never retried', async () => {
  const dir = fixture();
  let calls = 0;
  const fakeFetch = (async () => {
    calls += 1;
    const enc = new TextEncoder();
    let n = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        if (n === 0) { n = 1; c.enqueue(enc.encode(frame({ choices: [{ delta: { content: 'part' } }] }))); return; }
        c.error(new TypeError('terminated'));
      },
    });
    return new Response(body, { status: 200 });
  }) as unknown as typeof fetch;
  const result = await streamChat({ url: 'https://provider.example/v1/chat', model: 'm', messages: [], dataDir: dir, ...fast }, fakeFetch);
  assert.equal(calls, 1, 'nothing is retried once text was streamed');
  assert.equal(result.content, 'part');
  assert.deepEqual(result.toolCalls, []);
  assert.equal(result.incomplete?.reason, 'transport');
  assert.deepEqual(result.incomplete?.droppedTools, []);
  assert.equal(result.facts.finishReason, null, 'no finish frame ever arrived');
  assert.equal(result.facts.promptTokens, null);
  assert.equal(result.facts.completionTokens, null);
  assert.equal(result.facts.attempts, 1);
});

test('a stall after a delta returns the partial reply marked stall, reader released, no retry', async () => {
  const dir = fixture();
  let calls = 0;
  let cancelled = false;
  const fakeFetch = (async () => {
    calls += 1;
    const enc = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(enc.encode(frame({ choices: [{ delta: { reasoning: 'thinking about it' } }] }))); },
      cancel() { cancelled = true; },
    });
    return new Response(body, { status: 200 });
  }) as unknown as typeof fetch;
  const result = await streamChat(
    { url: 'https://provider.example/v1/chat', model: 'm', messages: [], dataDir: dir, retryBaseMs: 1, retryMaxMs: 5, stallMs: 40 },
    fakeFetch,
  );
  assert.equal(calls, 1);
  assert.equal(cancelled, true);
  assert.equal(result.incomplete?.reason, 'stall');
  assert.equal(result.content, '');
  assert.equal(result.reasoning, 'thinking about it');
  assert.equal(result.facts.finishReason, null);
});

test('a partial with a half-received tool call drops it and names it', async () => {
  const dir = fixture();
  const fakeFetch = (async () => {
    const enc = new TextEncoder();
    let n = 0;
    const toolDelta = { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'file_write', arguments: '{"path":"/a"' } }] } }] };
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        n += 1;
        if (n === 1) { c.enqueue(enc.encode(frame({ choices: [{ delta: { content: 'Checking. ' } }] }))); return; }
        if (n === 2) { c.enqueue(enc.encode(frame(toolDelta))); return; }
        c.error(new TypeError('terminated'));
      },
    });
    return new Response(body, { status: 200 });
  }) as unknown as typeof fetch;
  const result = await streamChat({ url: 'https://provider.example/v1/chat', model: 'm', messages: [], dataDir: dir, ...fast }, fakeFetch);
  assert.equal(result.incomplete?.reason, 'transport');
  assert.equal(result.content, 'Checking. ');
  assert.deepEqual(result.toolCalls, [], 'a half-received call is never trusted');
  assert.deepEqual(result.incomplete?.droppedTools, ['file_write']);
});

test('the stall budget is derived per call: base, context tiers, reasoning floor', () => {
  assert.equal(STALL_BASE_MS, 180_000);
  assert.equal(STALL_REASONING_FLOOR_MS, 600_000);
  assert.equal(deriveStallMs('gpt-5.1-chat', 1_000), 180_000);
  assert.equal(deriveStallMs('gpt-5.1-chat', 60_000), 240_000);
  assert.equal(deriveStallMs('gpt-5.1-chat', 120_000), 300_000);
  assert.equal(reasoningStallFloorMs('hf:deepseek-ai/DeepSeek-V4.1-Flash-1214'), 600_000);
  assert.equal(reasoningStallFloorMs('hf:Amazon-FMR/Ergo'), 600_000);
  assert.equal(reasoningStallFloorMs('deepseek-reasoner'), 600_000);
  assert.equal(reasoningStallFloorMs('gpt-5.1-chat'), null);
  assert.equal(reasoningStallFloorMs('some-other-deepseek-r1'), null, 'start-anchored, like Hermes');
  assert.equal(deriveStallMs('hf:deepseek-ai/DeepSeek-V4.1-Flash-1214', 1_000), 600_000, 'the floor wins over the base');
  assert.equal(deriveStallMs('hf:Amazon-FMR/Ergo', 120_000), 600_000);
});

test('the request body carries max_tokens and omits temperature when null', async () => {
  const dir = fixture();
  const bodies: Record<string, unknown>[] = [];
  const fakeFetch = (async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    return sse([frame({ choices: [{ delta: { content: 'ok' } }] })]);
  }) as unknown as typeof fetch;
  const base = { url: 'https://provider.example/v1/chat', model: 'm', messages: [], dataDir: dir, ...fast };
  await streamChat({ ...base, maxOutputTokens: 8_192, temperature: null }, fakeFetch);
  assert.equal(bodies[0].max_tokens, 8_192);
  assert.equal('temperature' in bodies[0], false);
  await streamChat({ ...base, maxOutputTokens: 0, temperature: 0.2 }, fakeFetch);
  assert.equal('max_tokens' in bodies[1], false);
  assert.equal(bodies[1].temperature, 0.2);
});

test('transport config defaults and clamped reads', () => {
  assert.equal(CONFIG_DEFAULTS.providerStallMs, 0, '0 = adaptive stall budget (0.105.0)');
  assert.equal(CONFIG_DEFAULTS.providerMaxAttempts, 3);
  assert.equal(CONFIG_DEFAULTS.providerRetryBaseMs, 1_000);
  assert.equal(CONFIG_DEFAULTS.providerRetryMaxMs, 15_000);
  assert.equal(CONFIG_DEFAULTS.maxOutputTokens, 32_768);
  assert.equal(CONFIG_DEFAULTS.temperature, null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-prov-cfg-'));
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
    providerMaxAttempts: 99, providerStallMs: 5_000, providerRetryBaseMs: 250, maxOutputTokens: 1024, temperature: 9,
  }));
  const cfg = loadConfig(dir);
  assert.equal(cfg.providerMaxAttempts, 10);
  assert.equal(cfg.providerStallMs, 5_000, 'an explicit positive deadline still wins');
  assert.equal(cfg.providerRetryBaseMs, 250);
  assert.equal(cfg.maxOutputTokens, 1024);
  assert.equal(cfg.temperature, 2);
  // A 0 in config.json is not an explicit deadline — the adaptive default holds.
  const dir0 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-prov-cfg0-'));
  fs.writeFileSync(path.join(dir0, 'config.json'), JSON.stringify({ providerStallMs: 0 }));
  assert.equal(loadConfig(dir0).providerStallMs, 0);
});

test('engine: a length finish_reason leaves a trail note on the assistant-turn step', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-prov-l2-'));
  const baseFacts = { ttftMs: 10, generationMs: 5, promptTokens: 50, cachedTokens: 0, completionTokens: 7, providerHost: 'test', httpStatus: 200 };
  let call = 0;
  const chatFn = (async () => {
    call += 1;
    return call === 1
      ? { content: 'cut off by the cap', facts: { ...baseFacts, finishReason: 'length', attempts: 1 }, toolCalls: [] }
      : { content: 'complete', facts: { ...baseFacts, finishReason: 'stop', attempts: 1 }, toolCalls: [] };
  }) as never;
  await runTurn({ cfg: { ...CONFIG_DEFAULTS }, dataDir: dir, chatFn }, { userText: 'first', emit: () => {} });
  await runTurn({ cfg: { ...CONFIG_DEFAULTS }, dataDir: dir, chatFn }, { userText: 'second', emit: () => {} });
  const finished = new TrailStore(dir, 500).readAll().filter((r) => r.state === 'finished');
  const steps = finished.map((r) => r.steps.find((s) => s.kind === 'assistant-turn'));
  assert.equal(steps[0]?.note, 'finish_reason=length');
  assert.equal(steps[0]?.call?.finishReason, 'length');
  assert.equal(steps[1]?.note, undefined);
  assert.equal(steps[1]?.call?.finishReason, 'stop');
});

// Provider transport hardening (0.88.0): retries with backoff, stall
// detection, Retry-After, finish_reason capture, max_tokens/temperature on
// the request body, and the partial-output guard. fetch is stubbed.
import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { streamChat, storeProviderKey } from '../src/provider';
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

test('a failure after a delta was streamed is surfaced, never retried', async () => {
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
  await assert.rejects(
    streamChat({ url: 'https://provider.example/v1/chat', model: 'm', messages: [], dataDir: dir, ...fast }, fakeFetch),
    /after partial output was streamed/,
  );
  assert.equal(calls, 1);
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
  assert.equal(CONFIG_DEFAULTS.providerStallMs, 60_000);
  assert.equal(CONFIG_DEFAULTS.providerMaxAttempts, 3);
  assert.equal(CONFIG_DEFAULTS.providerRetryBaseMs, 1_000);
  assert.equal(CONFIG_DEFAULTS.providerRetryMaxMs, 15_000);
  assert.equal(CONFIG_DEFAULTS.maxOutputTokens, 16_384);
  assert.equal(CONFIG_DEFAULTS.temperature, null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-prov-cfg-'));
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
    providerMaxAttempts: 99, providerStallMs: 5_000, providerRetryBaseMs: 250, maxOutputTokens: 1024, temperature: 9,
  }));
  const cfg = loadConfig(dir);
  assert.equal(cfg.providerMaxAttempts, 10);
  assert.equal(cfg.providerStallMs, 5_000);
  assert.equal(cfg.providerRetryBaseMs, 250);
  assert.equal(cfg.maxOutputTokens, 1024);
  assert.equal(cfg.temperature, 2);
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

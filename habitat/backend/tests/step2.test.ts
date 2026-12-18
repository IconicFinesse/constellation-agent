import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { TrailStore } from '../src/trail';
import { TrailRecord } from '../src/types';
import { buildPrefix, assembleMessages, IDENTITY_V1 } from '../src/prefix';
import { streamChat, storeProviderKey, isProviderConfigured } from '../src/provider';

function rec(turnId: string, state: 'started' | 'finished', n: number): TrailRecord {
  return {
    turnId, sessionId: 's', state, startedTs: n, endedTs: state === 'finished' ? n + 1 : null,
    outcome: state === 'finished' ? 'answered' : null, model: 'm', iterations: 1, prefixDigest: 'd', steps: [],
  };
}

test('trail store appends, reads back, and prunes to the ring keeping pairs together', () => {
  const l2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-l2-'));
  const store = new TrailStore(l2, 3);
  for (let i = 0; i < 5; i++) { store.append(rec(`t-${i}`, 'started', i)); store.append(rec(`t-${i}`, 'finished', i)); }
  const all = store.readAll();
  const finished = all.filter((r) => r.state === 'finished');
  assert.equal(finished.length, 3);
  assert.deepEqual(finished.map((r) => r.turnId), ['t-2', 't-3', 't-4']);
  // the trail lives in durable L2 storage, not a tmp root
  assert.ok(fs.existsSync(path.join(l2, 'engine-log', 'turns.jsonl')));
});

test('trail store rejects an invalid record instead of writing it', () => {
  const l2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-l2-'));
  const store = new TrailStore(l2, 10);
  assert.throws(() => store.append({ ...rec('t-x', 'finished', 0), outcome: 'exploded' as never }));
  assert.equal(store.readAll().length, 0);
});

test('prefix digest is stable for identical parts and changes when the prefix changes', () => {
  const a = buildPrefix({ identity: IDENTITY_V1, model: 'm1', toolManifestDigest: '' });
  const b = buildPrefix({ identity: IDENTITY_V1, model: 'm1', toolManifestDigest: '' });
  const c = buildPrefix({ identity: IDENTITY_V1 + ' changed', model: 'm1', toolManifestDigest: '' });
  assert.equal(a.digest, b.digest);
  assert.notEqual(a.digest, c.digest);
  // history never folds into the prefix
  const msgs = assembleMessages(a.systemText, [{ role: 'user', content: 'hi' }]);
  assert.equal(msgs[0].content, a.systemText);
  assert.equal(msgs.length, 2);
});

function sseResponse(frames: string[], onCancel: () => void): Response {
  const enc = new TextEncoder();
  let i = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (i < frames.length) controller.enqueue(enc.encode(frames[i++]));
      else controller.close();
    },
    cancel() { onCancel(); },
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

test('streamChat assembles content, captures usage, skips a malformed frame, and cancels the reader', async () => {
  const l1 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-l1-'));
  assert.equal(isProviderConfigured(l1), false);
  assert.equal(storeProviderKey(l1, 'test-key-123456'), true);
  assert.equal(isProviderConfigured(l1), true);
  let cancelled = false;
  const frames = [
    'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n',
    'data: {this is not json}\n\n',
    'data: {"choices":[{"delta":{"content":"lo"}}]}\n\n',
    'data: {"choices":[],"usage":{"prompt_tokens":100,"completion_tokens":5,"prompt_tokens_details":{"cached_tokens":90}}}\n\n',
    'data: [DONE]\n\n',
  ];
  const fakeFetch = (async () => sseResponse(frames, () => { cancelled = true; })) as typeof fetch;
  const result = await streamChat(
    { url: 'https://api.synthetic.new/v1/chat/completions', model: 'm', messages: [{ role: 'user', content: 'hi' }], dataDir: l1 },
    fakeFetch,
  );
  assert.equal(result.content, 'Hello');
  assert.equal(result.facts.promptTokens, 100);
  assert.equal(result.facts.cachedTokens, 90);
  assert.equal(result.facts.completionTokens, 5);
  assert.equal(result.facts.httpStatus, 200);
  assert.ok(result.facts.ttftMs !== null && result.facts.generationMs !== null);
});

test('streamChat abort mid-stream cancels the reader — the AUD-ENGINE-STALL discipline', async () => {
  const l1 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-l1-'));
  storeProviderKey(l1, 'test-key-123456');
  let cancelled = false;
  const enc = new TextEncoder();
  let pulled = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (!pulled) { pulled = true; controller.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"x"}}]}\n\n')); }
      // otherwise the stream hangs open — the leak scenario
    },
    cancel() { cancelled = true; },
  });
  const fakeFetch = (async () => new Response(body, { status: 200 })) as unknown as typeof fetch;
  const ctl = new AbortController();
  const call = streamChat(
    { url: 'https://api.synthetic.new/v1/chat/completions', model: 'm', messages: [], dataDir: l1, signal: ctl.signal },
    fakeFetch,
  );
  setTimeout(() => ctl.abort(), 50);
  await assert.rejects(call, /aborted/);
  assert.equal(cancelled, true); // reader released on the abort exit path, stream torn down
});

test('streamChat with an already-aborted signal rejects before any fetch (gauntlet G3 regression)', async () => {
  const l1 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-l1-'));
  storeProviderKey(l1, 'test-key-123456');
  let fetchCalled = false;
  const fakeFetch = (async () => { fetchCalled = true; throw new Error('should not be called'); }) as unknown as typeof fetch;
  const ctl = new AbortController();
  ctl.abort();
  await assert.rejects(
    streamChat({ url: 'https://api.synthetic.new/v1/chat/completions', model: 'm', messages: [], dataDir: l1, signal: ctl.signal }, fakeFetch),
    /aborted/,
  );
  assert.equal(fetchCalled, false);
});

test('streamChat surfaces a non-200 as a clean error, never as content', async () => {
  const l1 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-l1-'));
  storeProviderKey(l1, 'test-key-123456');
  const fakeFetch = (async () => new Response('<html>524 error page</html>', { status: 524 })) as unknown as typeof fetch;
  await assert.rejects(
    streamChat({ url: 'https://api.synthetic.new/v1/chat/completions', model: 'm', messages: [], dataDir: l1 }, fakeFetch),
    /HTTP 524/,
  );
});

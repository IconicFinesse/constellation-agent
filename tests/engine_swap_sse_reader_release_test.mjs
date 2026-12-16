// Focused coverage for the AUD-ENGINE-STALL-001 root cause: the streaming
// reader in `framework/js/sse-stream.js` never released its reader.
//
// The defect, proven by code read in the audit (Addendum C): `readStreamingResponse`
// had no `try/finally` and never called `reader.cancel()` anywhere, so every
// streamed model call that ended on `[DONE]` — the common success path — returned
// early leaving the reader locked and its HTTP connection un-returned to the
// browser's per-origin pool. Once the pool is exhausted the next `fetch()` never
// starts: no HTTP status, no `assistant-turn` step, no error, no log line — the
// exact 270 s of total silence the watchdog then ended. The companion defect:
// `parseEventBlock`'s unguarded `JSON.parse` turned ONE malformed `data:` frame
// into a whole failed turn.
//
// WHAT MAKES THESE CASES EVIDENCE: each drives the REAL exported
// `readStreamingResponse` over a fake reader whose `cancel()` is a spy, and
// asserts the release happened EXACTLY ONCE on that exit path. On the pristine
// tree every case is red (cancel is never called; the malformed-frame case
// rejects outright). The sequence case is the integration shape from the audit's
// verification plan: N back-to-back streamed calls, every one releasing — the
// property whose absence wedges a session after enough turns.
//
// Hermetic: no disk, no network, no DOM.

import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";

register(new URL("./mod_specifier_loader.mjs", import.meta.url), import.meta.url);

const sse = await import("../app/L0/_all/modules/_core/framework/js/sse-stream.js");

const DELTA_FRAME = 'data: {"choices":[{"delta":{"content":"hello"}}]}\n\n';
const DONE_FRAME = "data: [DONE]\n\n";
const MALFORMED_FRAME = "data: {this is not json}\n\n";

// A reader over fixed chunks. `failOnRead` (0-based) makes that read reject,
// which is how an aborted fetch surfaces inside the read loop.
function createSpyReader(chunks, { failOnRead = -1 } = {}) {
  let index = 0;

  const reader = {
    cancelCalls: 0,

    async read() {
      if (index === failOnRead) {
        index += 1;
        throw new Error("simulated read failure (abort)");
      }

      if (index >= chunks.length) {
        return { done: true, value: undefined };
      }

      const value = new TextEncoder().encode(chunks[index]);
      index += 1;

      return { done: false, value };
    },

    async cancel() {
      reader.cancelCalls += 1;
    }
  };

  return reader;
}

function createStreamResponse(reader) {
  return {
    body: { getReader: () => reader },
    headers: { get: (name) => (String(name).toLowerCase() === "content-type" ? "text/event-stream" : null) },
    ok: true,
    status: 200
  };
}

function collectDeltas() {
  const deltas = [];

  return { deltas, onDelta: (delta) => deltas.push(delta) };
}

test("[DONE] exit releases the reader exactly once", async () => {
  const reader = createSpyReader([DELTA_FRAME, DONE_FRAME]);
  const { deltas, onDelta } = collectDeltas();

  const meta = await sse.readStreamingResponse(createStreamResponse(reader), onDelta);

  assert.equal(meta.sawDoneMarker, true);
  assert.deepEqual(deltas, ["hello"]);
  assert.equal(reader.cancelCalls, 1);
});

test("natural end (no [DONE]) releases the reader exactly once", async () => {
  const reader = createSpyReader([DELTA_FRAME]);
  const { deltas, onDelta } = collectDeltas();

  const meta = await sse.readStreamingResponse(createStreamResponse(reader), onDelta);

  assert.equal(meta.sawDoneMarker, false);
  assert.deepEqual(deltas, ["hello"]);
  assert.equal(reader.cancelCalls, 1);
});

test("a failed read still releases the reader, and the error propagates", async () => {
  const reader = createSpyReader([DELTA_FRAME, DELTA_FRAME], { failOnRead: 1 });
  const { onDelta } = collectDeltas();

  await assert.rejects(() => sse.readStreamingResponse(createStreamResponse(reader), onDelta), /simulated read failure/u);
  assert.equal(reader.cancelCalls, 1);
});

test("a throwing onDelta still releases the reader, and the error propagates", async () => {
  const reader = createSpyReader([DELTA_FRAME, DONE_FRAME]);

  await assert.rejects(
    () =>
      sse.readStreamingResponse(createStreamResponse(reader), () => {
        throw new Error("renderer blew up");
      }),
    /renderer blew up/u
  );
  assert.equal(reader.cancelCalls, 1);
});

test("one malformed frame is skipped; the stream still completes and releases", async () => {
  const reader = createSpyReader([MALFORMED_FRAME, DELTA_FRAME, DONE_FRAME]);
  const { deltas, onDelta } = collectDeltas();

  const meta = await sse.readStreamingResponse(createStreamResponse(reader), onDelta);

  assert.equal(meta.sawDoneMarker, true);
  assert.equal(meta.payloadCount, 1);
  assert.deepEqual(deltas, ["hello"]);
  assert.equal(reader.cancelCalls, 1);
});

test("every call in a sequence releases its reader (the session-wedge shape)", async () => {
  const readers = [];

  for (let turn = 0; turn < 10; turn += 1) {
    const reader = createSpyReader([DELTA_FRAME, DONE_FRAME]);
    readers.push(reader);
    await sse.readStreamingResponse(createStreamResponse(reader), () => {});
  }

  assert.deepEqual(
    readers.map((reader) => reader.cancelCalls),
    readers.map(() => 1)
  );
});

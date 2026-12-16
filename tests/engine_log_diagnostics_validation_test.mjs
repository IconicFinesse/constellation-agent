// ENGINE LOG VALIDATION FOR THE DIAGNOSTICS ADDITIONS (v1.6).
//
// The server endpoint is the trail's integrity boundary: validation RETURNS a
// normalized record built from exactly the documented fields, so a field the
// endpoint does not name cannot reach the file. This suite pins that boundary
// for the two v1.6 additions — the `hold-released` step and the provider-facts
// fields on `assistant-turn` — in both directions: the new shapes are accepted
// and stored verbatim, and wrong-typed or unknown shapes are rejected with a
// 400 rather than coerced into a measurement nobody made.
//
// Hermetic: the endpoint runs against an `mkdtemp` tmpdir; no network, no
// app-data writes.

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const endpoint = await import("../server/api/engine_log.js");

function baseRecord(steps) {
  return {
    durationMs: 1200,
    iterations: 1,
    model: "gpt-x",
    outcome: "held",
    sessionId: "s-test",
    status: "finished",
    steps,
    tier: "tier1",
    toolCount: 5,
    ts: new Date().toISOString(),
    turnId: "t-test-1",
    usage: null,
    wireMessageCount: 3
  };
}

function assertBadRequest(fn, label) {
  assert.throws(
    fn,
    (error) => Number(error?.statusCode) === 400,
    `${label} must be rejected with a 400`
  );
}

test("a hold-released step is accepted and stored with exactly its documented fields", () => {
  const record = endpoint.normalizeTurnLogRecord(
    baseRecord([
      {
        actor: "user",
        // A smuggled field must be DROPPED by normalization, never stored.
        arguments: { path: "~/secret.txt" },
        status: "ok",
        tool: "file_delete",
        type: "hold-released",
        waitMs: 4200
      }
    ])
  );

  assert.deepEqual(Object.keys(record.steps[0]).sort(), ["actor", "status", "tool", "type", "waitMs"]);
  assert.deepEqual(record.steps[0], {
    actor: "user",
    status: "ok",
    tool: "file_delete",
    type: "hold-released",
    waitMs: 4200
  });
});

test("an assistant-turn step accepts provider facts and defaults absent ones to the unknowns", () => {
  const withFacts = endpoint.normalizeTurnLogRecord(
    baseRecord([
      {
        durationMs: 30,
        httpStatus: 200,
        iteration: 0,
        providerHost: "api.synthetic.new",
        textChars: 12,
        toolCallCount: 1,
        type: "assistant-turn"
      }
    ])
  );

  assert.equal(withFacts.steps[0].httpStatus, 200);
  assert.equal(withFacts.steps[0].providerHost, "api.synthetic.new");

  const withoutFacts = endpoint.normalizeTurnLogRecord(
    baseRecord([
      {
        durationMs: 30,
        iteration: 0,
        textChars: 12,
        toolCallCount: 1,
        type: "assistant-turn"
      }
    ])
  );

  assert.equal(withoutFacts.steps[0].httpStatus, null, "absent is unknown (null), never 0");
  assert.equal(withoutFacts.steps[0].providerHost, "");
});

test("an unknown step type is still rejected outright", () => {
  assertBadRequest(
    () =>
      endpoint.normalizeTurnLogRecord(
        baseRecord([{ type: "hold-released-ish", tool: "file_delete" }])
      ),
    "an unknown step type"
  );
});

test("wrong-typed provider facts are rejected, never coerced", () => {
  const step = {
    durationMs: 30,
    iteration: 0,
    textChars: 12,
    toolCallCount: 1,
    type: "assistant-turn"
  };

  assertBadRequest(
    () => endpoint.normalizeTurnLogRecord(baseRecord([{ ...step, httpStatus: "200" }])),
    "a string httpStatus"
  );
  assertBadRequest(
    () => endpoint.normalizeTurnLogRecord(baseRecord([{ ...step, httpStatus: -1 }])),
    "a negative httpStatus"
  );
  assertBadRequest(
    () => endpoint.normalizeTurnLogRecord(baseRecord([{ ...step, providerHost: 42 }])),
    "a numeric providerHost"
  );
});

test("a malformed hold-released step is rejected", () => {
  assertBadRequest(
    () =>
      endpoint.normalizeTurnLogRecord(
        baseRecord([{ status: "ok", tool: "file_delete", type: "hold-released", waitMs: 10 }])
      ),
    "a hold-released step missing its actor"
  );
  assertBadRequest(
    () =>
      endpoint.normalizeTurnLogRecord(
        baseRecord([
          { actor: "user", status: "ok", tool: "file_delete", type: "hold-released", waitMs: "ages" }
        ])
      ),
    "a hold-released step with a non-numeric waitMs"
  );
});

test("the new shapes round-trip through the endpoint's own storage", async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "engine-log-diagnostics-"));

  try {
    const context = { body: null, params: {}, dataDir: tmpDir };
    const posted = baseRecord([
      {
        durationMs: 30,
        httpStatus: 404,
        iteration: 0,
        providerHost: "api.synthetic.new",
        textChars: 0,
        toolCallCount: 0,
        type: "assistant-turn"
      },
      { actor: "user", status: "ok", tool: "file_delete", type: "hold-released", waitMs: 900 }
    ]);

    await endpoint.post({ ...context, body: posted });
    const read = await endpoint.get({ ...context, params: { limit: 10 } });

    assert.equal(read.records.length, 1);
    assert.equal(read.records[0].steps[0].httpStatus, 404);
    assert.equal(read.records[0].steps[0].providerHost, "api.synthetic.new");
    assert.equal(read.records[0].steps[1].type, "hold-released");
    assert.equal(read.records[0].steps[1].waitMs, 900);
  } finally {
    await rm(tmpDir, { force: true, recursive: true });
  }
});

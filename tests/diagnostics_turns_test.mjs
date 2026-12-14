// DIAGNOSTICS TURN MERGE (v1.6).
//
// The Diagnostics page derives everything it shows from the engine turn log's
// raw record stream, and that derivation lives in ONE pure module
// (`diagnostics/turns.js`) so the page and this suite can never hold two
// readings of the same trail. This suite pins the merge: started/finished
// pairing, the orphan-started stall signature, the holds join across records,
// the summary stats with their honest nulls, and the filter whose `stalled`
// word covers both stall shapes.
//
// Hermetic: pure functions over hand-built records. No I/O at all.

import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";

register(new URL("./mod_specifier_loader.mjs", import.meta.url), import.meta.url);

const { filterTurnRows, mergeTurnLogRecords } = await import(
  "/modules/_core/diagnostics/turns.js"
);

const T0 = "2026-12-13T10:00:00.000Z";
const T1 = "2026-12-13T10:01:00.000Z";
const T2 = "2026-12-13T10:02:00.000Z";
const T3 = "2026-12-13T10:03:00.000Z";

function started(turnId, ts, extra = {}) {
  return {
    durationMs: 0,
    iterations: 0,
    model: "gpt-x",
    outcome: "",
    sessionId: "s-1",
    status: "started",
    steps: [],
    tier: "tier1",
    toolCount: 0,
    ts,
    turnId,
    usage: null,
    wireMessageCount: 0,
    ...extra
  };
}

function finished(turnId, ts, extra = {}) {
  return {
    durationMs: 900,
    iterations: 1,
    model: "gpt-x",
    outcome: "answered",
    sessionId: "s-1",
    status: "finished",
    steps: [{ durationMs: 900, httpStatus: 200, iteration: 0, providerHost: "api.example.com", textChars: 5, toolCallCount: 0, type: "assistant-turn" }],
    tier: "tier1",
    toolCount: 5,
    ts,
    turnId,
    usage: {
      cachedTokens: null,
      completionTokens: 10,
      createdCacheTokens: null,
      modelCalls: 1,
      promptTokens: 20,
      totalTokens: 30,
      turnsWithUsage: 1
    },
    wireMessageCount: 3,
    ...extra
  };
}

test("started and finished records pair into one turn row, newest first", () => {
  const { turns } = mergeTurnLogRecords(
    [started("t-1", T0), finished("t-1", T1), started("t-2", T2), finished("t-2", T3)],
    4
  );

  assert.equal(turns.length, 2);
  assert.equal(turns[0].turnId, "t-2", "newest first");
  assert.equal(turns[0].outcome, "answered");
  assert.equal(turns[0].orphan, false);
  assert.equal(turns[0].startedTs, T2);
  assert.equal(turns[0].finishedTs, T3);
  assert.equal(turns[0].usage.totalTokens, 30);
});

test("an orphan started record is a stalled turn — the stall signature", () => {
  const { stats, turns } = mergeTurnLogRecords([started("t-wedged", T0)], 1);

  assert.equal(turns.length, 1);
  assert.equal(turns[0].orphan, true);
  assert.equal(turns[0].outcome, "stalled", "derived, because the turn never reported one");
  assert.equal(turns[0].finishedTs, "");
  assert.equal(turns[0].usage, null, "no usage was ever reported — null, not zero");
  assert.equal(stats.stalledCount, 1);
  assert.equal(stats.countsByOutcome.stalled, 1);
});

test("a finished record with no started twin stands on its own", () => {
  const { turns } = mergeTurnLogRecords([finished("t-solo", T1)], 1);

  assert.equal(turns.length, 1);
  assert.equal(turns[0].orphan, false);
  assert.equal(turns[0].startedTs, T1);
});

test("the holds join pairs a held dispatch with its release in a later record", () => {
  const heldTurn = finished("t-hold", T1, {
    outcome: "held",
    steps: [
      { argsBytes: 20, isError: false, position: 0, resultBytes: 90, status: "held", tool: "file_delete", type: "dispatch" }
    ]
  });
  const continuation = finished("t-cont", T3, {
    steps: [
      { actor: "user", status: "ok", tool: "file_delete", type: "hold-released", waitMs: 45000 },
      { durationMs: 100, httpStatus: 200, iteration: 0, providerHost: "api.example.com", textChars: 4, toolCallCount: 0, type: "assistant-turn" }
    ],
    turnId: "t-cont"
  });

  const { holds, stats } = mergeTurnLogRecords(
    [started("t-hold", T0), heldTurn, started("t-cont", T2), continuation],
    4
  );

  assert.equal(holds.length, 1);
  assert.equal(holds[0].tool, "file_delete");
  assert.equal(holds[0].heldTurnId, "t-hold");
  assert.equal(holds[0].released, true);
  assert.equal(holds[0].actor, "user");
  assert.equal(holds[0].waitMs, 45000);
  assert.equal(holds[0].releaseStatus, "ok");
  assert.equal(stats.heldCount, 1);
  assert.equal(stats.releasedCount, 1);
  assert.equal(stats.unreleasedCount, 0);
});

test("a hold with no release in the window stays unreleased", () => {
  const heldTurn = finished("t-hold", T1, {
    outcome: "held",
    steps: [
      { argsBytes: 20, isError: false, position: 0, resultBytes: 90, status: "held", tool: "file_delete", type: "dispatch" }
    ]
  });

  const { holds, stats } = mergeTurnLogRecords([started("t-hold", T0), heldTurn], 2);

  assert.equal(holds.length, 1);
  assert.equal(holds[0].released, false);
  assert.equal(holds[0].waitMs, null);
  assert.equal(stats.unreleasedCount, 1);
});

test("a release whose hold scrolled out of the ring still lists, honestly unanchored", () => {
  const releaseOnly = finished("t-release", T1, {
    outcome: "stopped",
    steps: [{ actor: "user", status: "denied", tool: "file_delete", type: "hold-released", waitMs: 800 }]
  });

  const { holds } = mergeTurnLogRecords([releaseOnly], 1);

  assert.equal(holds.length, 1);
  assert.equal(holds[0].released, true);
  assert.equal(holds[0].heldTurnId, "", "the hold itself is gone from the window and the row says so");
  assert.equal(holds[0].releaseStatus, "denied");
});

test("stats count records, turns and outcomes without inventing numbers", () => {
  const { stats } = mergeTurnLogRecords(
    [
      started("t-1", T0),
      finished("t-1", T1),
      started("t-2", T2),
      finished("t-2", T3, { outcome: "error", usage: null })
    ],
    12
  );

  assert.equal(stats.recordsHeld, 4);
  assert.equal(stats.totalKnown, 12, "the server's total, not the page size");
  assert.equal(stats.turnCount, 2);
  assert.equal(stats.oldestTs, T0);
  assert.equal(stats.countsByOutcome.answered, 1);
  assert.equal(stats.countsByOutcome.error, 1);
  assert.equal(stats.countsByOutcome.held, 0);
});

test("the stalled filter covers orphans and finished stalled outcomes alike", () => {
  const { turns } = mergeTurnLogRecords(
    [
      started("t-orphan", T0),
      started("t-watchdog", T1),
      finished("t-watchdog", T2, { outcome: "stalled" }),
      started("t-fine", T2),
      finished("t-fine", T3)
    ],
    5
  );

  const stalled = filterTurnRows(turns, { outcome: "stalled" });

  assert.deepEqual(
    stalled.map((turn) => turn.turnId).sort(),
    ["t-orphan", "t-watchdog"],
    "one filter word, both stall shapes"
  );
});

test("the text filter matches tool names and model, and the outcome filter composes", () => {
  const { turns } = mergeTurnLogRecords(
    [
      started("t-1", T0),
      finished("t-1", T1, {
        steps: [
          { argsBytes: 5, isError: false, position: 0, resultBytes: 5, status: "ok", tool: "file_read", type: "dispatch" }
        ]
      }),
      started("t-2", T2),
      finished("t-2", T3, { model: "other-model" })
    ],
    4
  );

  assert.deepEqual(filterTurnRows(turns, { query: "file_read" }).map((t) => t.turnId), ["t-1"]);
  assert.deepEqual(filterTurnRows(turns, { query: "OTHER" }).map((t) => t.turnId), ["t-2"]);
  assert.deepEqual(filterTurnRows(turns, { outcome: "answered", query: "file_read" }).map((t) => t.turnId), ["t-1"]);
  assert.deepEqual(filterTurnRows(turns, { outcome: "error", query: "file_read" }), []);
  assert.equal(filterTurnRows(turns, {}).length, 2, "no filters keeps every turn");
});

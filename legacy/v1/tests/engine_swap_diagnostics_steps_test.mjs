// DIAGNOSTICS INSTRUMENTATION (v1.6): HOLD-RELEASE STEPS + PROVIDER FACTS.
//
// WHY THIS SUITE EXISTS. The Diagnostics module reads the engine turn log, and
// v1.6 adds the two facts the trail could not previously say: that a held
// destructive call was RELEASED (by whom, after how long, with what final
// status), and WHERE each model call went (provider host) plus the HTTP status
// it answered with. Both additions are content-free by the turn log's standing
// rule — this suite pins the step shapes field-for-field, proves no extra
// field can leak through the one event -> step choke point, and drives the
// real session + real turn driver through a hold so the release lands in the
// record of the turn that executes the released call.
//
// Hermetic: no network, no keys, no app-data writes. Every transport is a
// scripted sender; every log write lands in a recording stub.

import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";

register(new URL("./mod_specifier_loader.mjs", import.meta.url), import.meta.url);

const { TURN_LOG_STEP_TYPE, appendTurnLogStep, createTurnLogRecord, turnLogStepFromEvent } =
  await import("/modules/_core/framework/js/engine-swap/turn-log.js");
const { createTier1Session } = await import(
  "/modules/_core/framework/js/engine-swap/tier1-session.js"
);
const { createTier1TurnDriver } = await import(
  "/modules/_core/framework/js/engine-swap/turn-driver.js"
);
const endpoint = await import("../server/api/engine_log.js");

// --- the mapper: hold-released ---------------------------------------------

test("the hold-released step is built from the live event with exactly its five fields", () => {
  const step = turnLogStepFromEvent(
    {
      actor: "user",
      // Fields a raw event may carry that must NEVER reach the record: the
      // approved arguments, the hold description, the call id, result content.
      arguments: { path: "~/secret.txt" },
      callId: "call_9",
      description: "delete the file ~/secret.txt",
      release: "confirmed",
      result: { content: "deleted ~/secret.txt" },
      status: "ok",
      tool: "file_delete",
      type: "hold-released",
      waitMs: 4200
    },
    { durationMs: 10 }
  );

  assert.deepEqual(Object.keys(step).sort(), ["actor", "status", "tool", "type", "waitMs"]);
  assert.deepEqual(step, {
    actor: "user",
    status: "ok",
    tool: "file_delete",
    type: "hold-released",
    waitMs: 4200
  });
  assert.ok(!JSON.stringify(step).includes("secret"), "no argument value may reach the step");
});

test("the client and server step vocabularies move in lockstep for hold-released", () => {
  assert.equal(TURN_LOG_STEP_TYPE.HOLD_RELEASED, "hold-released");
  assert.ok(endpoint.STEP_TYPES.includes("hold-released"), "an unknown step type would 400 the record");
});

test("appendTurnLogStep accepts a hold-released step instead of dropping it", () => {
  const record = createTurnLogRecord({ model: "m", tier: "tier1" });
  const step = turnLogStepFromEvent(
    { actor: "cancelled", status: "cancelled", tool: "file_delete", type: "hold-released", waitMs: 5 },
    {}
  );

  appendTurnLogStep(record, step);

  assert.equal(record.steps.length, 1);
  assert.equal(record.steps[0].type, "hold-released");
});

// --- the mapper: provider facts on assistant-turn ---------------------------

test("an assistant-turn step carries the provider host (host only) and the HTTP status", () => {
  const step = turnLogStepFromEvent(
    {
      httpStatus: 200,
      iteration: 1,
      providerHost: "https://api.synthetic.new/openai/v1/chat/completions?key=hidden",
      text: "answer text",
      toolCalls: [],
      type: "assistant-turn"
    },
    { durationMs: 25 }
  );

  assert.equal(step.providerHost, "api.synthetic.new", "the host survives; path and query never do");
  assert.equal(step.httpStatus, 200);
  assert.ok(!JSON.stringify(step).includes("hidden"), "no query value may reach the step");
  assert.ok(!JSON.stringify(step).includes("answer text"), "no reply text may reach the step");
});

test("an assistant-turn step without provider facts records the honest unknowns", () => {
  const step = turnLogStepFromEvent(
    { iteration: 0, text: "", toolCalls: [], type: "assistant-turn" },
    { durationMs: 3 }
  );

  assert.equal(step.httpStatus, null, "unknown is null, never a fabricated 0");
  assert.equal(step.providerHost, "");
});

// --- the session: releases are emitted at the one settle seam ---------------

function createFakeApi() {
  const calls = [];

  function record(name) {
    return async (...args) => {
      calls.push({ args, name });
      return { ok: true };
    };
  }

  return {
    calls,
    fileDelete: record("fileDelete"),
    fileList: record("fileList"),
    fileRead: record("fileRead"),
    fileWrite: record("fileWrite")
  };
}

function createScriptedSender(script) {
  let index = 0;

  return async function sendCompletion() {
    const step = script[Math.min(index, script.length - 1)];
    index += 1;
    const toolCalls = Array.isArray(step.toolCalls)
      ? step.toolCalls.map((call) => ({
          function: { arguments: call.arguments, name: call.name },
          id: call.id
        }))
      : [];

    return {
      choices: [
        {
          finish_reason: toolCalls.length ? "tool_calls" : "stop",
          message: { content: step.text || "", tool_calls: toolCalls }
        }
      ]
    };
  };
}

function createHeldSession({ api = createFakeApi(), events = [], script } = {}) {
  return createTier1Session({
    api,
    apiEndpoint: "https://api.openai.com/v1/chat/completions",
    history: [],
    model: "gpt-x",
    onEvent: (event) => events.push(event),
    providerKey: "openai",
    sendCompletion: createScriptedSender(
      script || [{ toolCalls: [{ arguments: '{"path":"~/a.txt"}', id: "c1", name: "file_delete" }] }]
    ),
    systemPrompt: "You are a test agent.",
    userContent: "delete my file"
  });
}

test("confirming a held call emits one hold-released event with the execution's real status", async () => {
  const api = createFakeApi();
  const events = [];
  const session = createHeldSession({ api, events });

  await session.run();
  const executed = await session.confirmHeld();

  assert.equal(executed.status, "ok");
  const releases = events.filter((event) => event.type === "hold-released");

  assert.equal(releases.length, 1, "exactly one release is reported");
  assert.equal(releases[0].actor, "user");
  assert.equal(releases[0].release, "confirmed");
  assert.equal(releases[0].status, "ok", "the gated call's final status, not the consent word");
  assert.equal(releases[0].tool, "file_delete");
  assert.ok(Number.isInteger(releases[0].waitMs) && releases[0].waitMs >= 0, "the wait is a count");

  assert.equal(await session.confirmHeld(), null, "a second confirm settles nothing");
  assert.equal(
    events.filter((event) => event.type === "hold-released").length,
    1,
    "and reports nothing a second time"
  );
});

test("the post-hold continuation reports itself settled through the same observer", async () => {
  const api = createFakeApi();
  const events = [];
  const session = createHeldSession({
    api,
    events,
    script: [
      { toolCalls: [{ arguments: '{"path":"~/a.txt"}', id: "c1", name: "file_delete" }] },
      { text: "Deleted, as approved." }
    ]
  });

  const held = await session.run();
  const executed = await session.confirmHeld();
  const continuation = await session.runContinuation({
    messages: held.messages,
    toolResultText: session.formatOutcome(executed)
  });

  assert.equal(continuation.status, "answered");
  const settled = events.filter((event) => event.type === "continuation-settled");

  assert.equal(settled.length, 1);
  assert.equal(settled[0].status, "answered");
  assert.ok(Array.isArray(settled[0].turns), "the continuation's turn records ride along for usage");
});

test("denying a held call emits a user release with status denied and executes nothing", async () => {
  const api = createFakeApi();
  const events = [];
  const session = createHeldSession({ api, events });

  await session.run();
  session.denyHeld();

  const releases = events.filter((event) => event.type === "hold-released");

  assert.equal(releases.length, 1);
  assert.equal(releases[0].actor, "user");
  assert.equal(releases[0].release, "denied");
  assert.equal(releases[0].status, "denied");
  assert.equal(api.calls.length, 0, "a denial executes nothing");
});

test("cancelling a held call emits a cancelled release — the actor word the code can know", async () => {
  const api = createFakeApi();
  const events = [];
  const session = createHeldSession({ api, events });

  await session.run();
  session.cancelHeld();

  const releases = events.filter((event) => event.type === "hold-released");

  assert.equal(releases.length, 1);
  assert.equal(releases[0].actor, "cancelled");
  assert.equal(releases[0].release, "cancelled");
  assert.equal(releases[0].status, "cancelled");
  assert.equal(api.calls.length, 0);
});

test("settling with nothing held emits nothing", async () => {
  const events = [];
  const session = createHeldSession({ events, script: [{ text: "no calls here" }] });

  await session.run();
  session.denyHeld();
  session.cancelHeld();

  assert.equal(events.filter((event) => event.type === "hold-released").length, 0);
});

// --- the driver: the release lands in the executing turn's record -----------

function createRecordingDriver() {
  const records = [];
  const api = {
    engineLogWrite(record) {
      records.push(record);
      return Promise.resolve({ ok: true, stored: records.length });
    }
  };
  const driver = createTier1TurnDriver({
    inputs: {
      runtime: () => ({ api }),
      settings: () => ({ model: "settings-model" })
    },
    surface: {}
  });

  return { driver, records };
}

test("a confirmed release opens the continuation's record and the settled signal closes it", () => {
  const { driver, records } = createRecordingDriver();

  driver.recordEngineTurnLogEvent({
    actor: "user",
    model: "gpt-x",
    release: "confirmed",
    status: "ok",
    tool: "file_delete",
    type: "hold-released",
    waitMs: 3000
  });

  assert.equal(records.length, 1, "the continuation record's started snapshot is emitted");
  assert.equal(records[0].status, "started");
  assert.equal(records[0].tier, "tier1", "a hold can only exist on a Tier 1 session");
  assert.equal(records[0].model, "gpt-x");

  driver.recordEngineTurnLogEvent({ iteration: 0, text: "done", toolCalls: [], type: "assistant-turn" });
  driver.recordEngineTurnLogEvent({
    status: "answered",
    toolCount: 5,
    turns: [],
    type: "continuation-settled",
    wireMessageCount: 4
  });

  assert.equal(records.length, 2, "the settled signal finishes the record");
  const finished = records[1];

  assert.equal(finished.status, "finished");
  assert.equal(finished.outcome, "answered");
  assert.equal(finished.turnId, records[0].turnId, "the pair shares one turnId");
  assert.deepEqual(
    finished.steps.map((step) => step.type),
    ["hold-released", "assistant-turn"],
    "the release heads the record of the turn that executed the released call"
  );
  assert.equal(finished.steps[0].actor, "user");
  assert.equal(finished.steps[0].waitMs, 3000);
  assert.equal(finished.toolCount, 5);
});

test("a denied release leaves a short finished record whose step carries the real outcome", () => {
  const { driver, records } = createRecordingDriver();

  driver.recordEngineTurnLogEvent({
    actor: "user",
    model: "gpt-x",
    release: "denied",
    status: "denied",
    tool: "file_delete",
    type: "hold-released",
    waitMs: 1200
  });

  const finished = records.filter((record) => record.status === "finished");

  assert.equal(finished.length, 1, "no continuation follows a denial, so the record closes at once");
  assert.equal(finished[0].outcome, "stopped", "the consent question ended without execution");
  assert.equal(finished[0].steps.length, 1);
  assert.equal(finished[0].steps[0].type, "hold-released");
  assert.equal(finished[0].steps[0].status, "denied");
});

test("a release arriving while a turn record is active appends to that record", () => {
  const { driver, records } = createRecordingDriver();

  driver.beginEngineTurnLog({ model: "gpt-x", tier: "tier1" });
  const emittedBefore = records.length;

  driver.recordEngineTurnLogEvent({
    actor: "user",
    model: "gpt-x",
    release: "confirmed",
    status: "ok",
    tool: "file_delete",
    type: "hold-released",
    waitMs: 10
  });

  assert.equal(records.length, emittedBefore, "no second record is opened mid-turn");

  const finished = driver.finishEngineTurnLog({ outcome: "answered", toolCount: 5, turns: [], wireMessageCount: 2 });

  assert.deepEqual(
    finished.steps.map((step) => step.type),
    ["hold-released"]
  );
});

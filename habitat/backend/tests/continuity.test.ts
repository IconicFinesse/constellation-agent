import { test } from 'node:test';
import * as assert from 'node:assert';
import {
  applyContinuityOperations,
  emptyContinuityState,
  parseContinuityCandidate,
  renderContinuity,
  type ContinuitySource,
} from '../src/continuity';

function sources(entries: Record<string, [role: string, text: string]>): Map<string, ContinuitySource> {
  return new Map(Object.entries(entries).map(([id, [role, text]]) => [id, { role, text, hash: `hash-${id}` }]));
}

test('continuity: an added decision gets a stable reducer ID and deterministic typed rendering', () => {
  const base = emptyContinuityState();
  const candidate = parseContinuityCandidate(JSON.stringify({
    add: [{
      kind: 'decision',
      text: 'Compaction keeps raw history and overlays typed state.',
      sources: ['m:1'],
    }],
    transition: [],
  }));
  const reduced = applyContinuityOperations(base, candidate, sources({ 'm:1': ['user', 'Keep raw history.'] }));
  assert.equal(reduced.added, 1);
  assert.equal(reduced.state.records[0].id, 'r1');
  assert.equal(reduced.state.records[0].status, 'active');
  assert.deepEqual(reduced.state.records[0].sources, [{ message: 'm:1', hash: 'hash-m:1', role: 'user' }]);
  const rendered = renderContinuity(reduced.state, { coversUntil: 4 });
  assert.equal(rendered, renderContinuity(reduced.state, { coversUntil: 4 }), 'stable across calls');
  assert.ok(rendered.includes('"id":"r1"'));
  assert.ok(rendered.includes(JSON.stringify('Compaction keeps raw history and overlays typed state.')));
  assert.ok(rendered.includes('covers 4 messages'));
  assert.equal(base.records.length, 0, 'base state is not mutated');
});

test('continuity: a correction supersedes the earlier decision instead of competing with it', () => {
  const first = applyContinuityOperations(emptyContinuityState(), parseContinuityCandidate(JSON.stringify({
    add: [{ kind: 'decision', text: 'Use A.', sources: ['m:1'] }],
    transition: [],
  })), sources({ 'm:1': ['user', 'Use A.'] })).state;
  const second = applyContinuityOperations(first, parseContinuityCandidate(JSON.stringify({
    add: [{ kind: 'correction', text: 'Use B instead.', sources: ['m:2'], supersedes: ['r1'] }],
    transition: [],
  })), sources({ 'm:2': ['user', 'Actually use B.'] }));
  assert.equal(second.added, 1);
  assert.equal(second.state.records[0].status, 'superseded');
  assert.deepEqual(second.state.records[0].supersededBy, ['r2']);
  const rendered = renderContinuity(second.state, { coversUntil: 3 });
  assert.ok(rendered.includes(JSON.stringify('Use B instead.')));
  assert.ok(!rendered.includes(JSON.stringify('Use A.')));
});

test('continuity: an open thread survives a no-op and retires only on an explicit sourced resolution', () => {
  const opened = applyContinuityOperations(emptyContinuityState(), parseContinuityCandidate(JSON.stringify({
    add: [{ kind: 'open_thread', text: 'Waiting to verify deployment.', sources: ['m:1'] }],
    transition: [],
  })), sources({ 'm:1': ['assistant', 'Need to verify deployment.'] })).state;
  const noop = applyContinuityOperations(opened, parseContinuityCandidate('{"add":[],"transition":[]}'), new Map());
  assert.equal(noop.state.revision, opened.revision, 'a no-op does not churn the revision');
  assert.ok(renderContinuity(noop.state, { coversUntil: 2 }).includes('Waiting to verify deployment.'));
  const resolved = applyContinuityOperations(opened, parseContinuityCandidate(JSON.stringify({
    add: [],
    transition: [{ id: 'r1', status: 'resolved', sources: ['m:2'] }],
  })), sources({ 'm:2': ['user', 'Verified live.'] }));
  assert.equal(resolved.state.records[0].status, 'resolved');
  assert.equal(resolved.state.records[0].sources[1].message, 'm:2', 'resolution evidence joins the record');
  assert.ok(!renderContinuity(resolved.state, { coversUntil: 3 }).includes('Waiting to verify deployment.'));
});

test('continuity: anchors must be exact cited substrings and one invalid operation rejects the whole candidate atomically', () => {
  const table = sources({ 'm:1': ['user', 'Rule: never rewrite stored history.'] });
  const base = applyContinuityOperations(emptyContinuityState(), parseContinuityCandidate(JSON.stringify({
    add: [{ kind: 'open_thread', text: 'An existing thread.', sources: ['m:1'] }],
    transition: [],
  })), table).state;
  const before = JSON.stringify(base);
  const bad = parseContinuityCandidate(JSON.stringify({
    add: [
      { kind: 'fact', text: 'A valid first addition.', sources: ['m:1'] },
      { kind: 'anchor', text: 'never rewrite history', sources: ['m:1'] },
    ],
    transition: [{ id: 'r1', status: 'resolved', sources: ['m:1'] }],
  }));
  assert.throws(() => applyContinuityOperations(base, bad, table), /anchor.*exact/i);
  assert.equal(JSON.stringify(base), before, 'the base state survives a rejected candidate byte-identically');
  const correctionWithoutTarget = parseContinuityCandidate('{"add":[{"kind":"correction","text":"x","sources":["m:1"]}],"transition":[]}');
  assert.throws(() => applyContinuityOperations(base, correctionWithoutTarget, table), /must supersede/);
  const resolutionOfDecision = parseContinuityCandidate('{"add":[],"transition":[{"id":"r1","status":"resolved","sources":["m:1"]}]}');
  // r1 is an open thread here, so resolving it is valid; only a non-open target rejects.
  const decisionBase = applyContinuityOperations(emptyContinuityState(), parseContinuityCandidate('{"add":[{"kind":"decision","text":"d","sources":["m:1"]}],"transition":[]}'), table).state;
  assert.throws(() => applyContinuityOperations(decisionBase, resolutionOfDecision, table), /only an open_thread/);
  assert.throws(() => parseContinuityCandidate('{"add":], "transition":[]}'), /valid JSON/);
  assert.throws(() => parseContinuityCandidate('{"add":[],"transition":[]} trailing'), /valid JSON/);
  assert.throws(() => parseContinuityCandidate('{"add":[{"kind":"decision","text":"x","sources":["m:1"],"extra":1}],"transition":[]}'), /unknown field/i);
});

test('continuity: schema rejects duplicate operations and bad references; a mixed candidate advances one revision atomically', () => {
  const table = sources({ 'm:1': ['user', 'Open thread evidence.'], 'm:2': ['user', 'It is resolved now.'], 'm:3': ['user', 'A durable fact.'] });
  const opened = applyContinuityOperations(emptyContinuityState(), parseContinuityCandidate(JSON.stringify({
    add: [{ kind: 'open_thread', text: 'Open.', sources: ['m:1'] }], transition: [],
  })), table).state;
  const mixed = applyContinuityOperations(opened, parseContinuityCandidate(JSON.stringify({
    add: [{ kind: 'fact', text: 'Named fact.', sources: ['m:3'] }],
    transition: [{ id: 'r1', status: 'resolved', sources: ['m:2'] }],
  })), table).state;
  assert.equal(mixed.revision, opened.revision + 1, 'one accepted candidate is one revision');
  assert.equal(mixed.records[0].status, 'resolved');
  assert.equal(mixed.records[1].id, 'r2');
  const base = JSON.stringify(mixed);
  assert.throws(() => parseContinuityCandidate(JSON.stringify({ add: [{ kind: 'fact', text: 'x', sources: ['m:1', 'm:1'] }], transition: [] })), /duplicate source/i);
  assert.throws(() => parseContinuityCandidate(JSON.stringify({ add: [{ kind: 'correction', text: 'x', sources: ['m:1'], supersedes: ['r1', 'r1'] }], transition: [] })), /duplicate supersed/i);
  assert.throws(() => parseContinuityCandidate(JSON.stringify({ add: [{ kind: 'fact', text: 'same', sources: ['m:3'] }, { kind: 'fact', text: 'same', sources: ['m:3'] }], transition: [] })), /duplicate operation/i);
  assert.throws(() => applyContinuityOperations(opened, parseContinuityCandidate('{"add":[],"transition":[{"id":"r1","status":"uncertain","sources":["m:2"]}]}'), table), /status is invalid/);
  assert.throws(() => parseContinuityCandidate('{"add":[{"kind":"fact","text":"x","sources":["m:1","m:9"]}],"transition":[]}') && applyContinuityOperations(mixed, parseContinuityCandidate('{"add":[{"kind":"fact","text":"x","sources":["m:1","m:9"]}],"transition":[]}'), table), /unknown source m:9/);
  assert.throws(() => applyContinuityOperations(mixed, parseContinuityCandidate('{"add":[{"kind":"fact","text":"y","sources":["m:3"]}],"transition":[{"id":"r99","status":"resolved","sources":["m:2"]}]}'), table), /unknown transition target/);
  assert.throws(() => applyContinuityOperations(opened, parseContinuityCandidate('{"add":[{"kind":"fact","text":"y","sources":["m:3"]}],"transition":[{"id":"r99","status":"resolved","sources":["m:2"]}]}'), table), /unknown transition target/);
  assert.equal(JSON.stringify(mixed), base, 'rejected operations never alter stored state');
});

test('continuity: legacy digest is retained verbatim under its own section for rollback-compatible migration', () => {
  const rendered = renderContinuity(emptyContinuityState(), { coversUntil: 7, legacyDigest: 'OLD PROSE DIGEST\nunchanged' });
  assert.ok(rendered.includes('[legacy digest]\nOLD PROSE DIGEST\nunchanged'));
  assert.equal(rendered, renderContinuity(emptyContinuityState(), { coversUntil: 7, legacyDigest: 'OLD PROSE DIGEST\nunchanged' }));
});




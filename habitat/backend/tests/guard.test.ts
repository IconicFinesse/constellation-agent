// Loop-steer guard (0.96.0, item 10) — soft nudges only: three identical
// consecutive calls or a 2–4 step cycle queue a system nudge for the next
// iteration and land a `guard` trail step. No cap, no hard stop.
import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runTurn, guardCall, newGuardState, canonicalArgs, STALL_GUARD_IDENTICAL_CALL_THRESHOLD } from '../src/engine';
import { CONFIG_DEFAULTS } from '../src/config';
import { TrailStore } from '../src/trail';
import { CallResult } from '../src/provider';

const facts = { ttftMs: 10, generationMs: 20, promptTokens: 100, cachedTokens: 50, completionTokens: 10, providerHost: 'test', httpStatus: 200, finishReason: 'stop', attempts: 1 };

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-guard-'));
}

interface WireMsg { role: string; content: unknown }

test('canonicalArgs sorts keys so argument order never changes the call identity', () => {
  assert.equal(canonicalArgs({ a: 1, b: 2 }), canonicalArgs({ b: 2, a: 1 }));
  assert.equal(canonicalArgs({ x: { b: 1, a: 2 } }), canonicalArgs({ x: { a: 2, b: 1 } }));
  assert.notEqual(canonicalArgs({ a: 1 }), canonicalArgs({ a: 2 }));
});

test('three identical consecutive calls nudge once at the threshold, and again every 3', () => {
  const s = newGuardState();
  assert.equal(guardCall(s, 'file_read', { path: 'a.txt' }), null, 'call 1');
  assert.equal(guardCall(s, 'file_read', { path: 'a.txt' }), null, 'call 2');
  const v3 = guardCall(s, 'file_read', { path: 'a.txt' });
  assert.ok(v3, 'call 3 nudges');
  assert.ok(v3!.nudge.includes('You have called file_read with the same arguments 3 times'));
  assert.ok(!v3!.nudge.includes('a.txt'), 'the nudge carries the tool name, never argument values');
  assert.equal(v3!.note, 'identical ×3: file_read');
  assert.equal(guardCall(s, 'file_read', { path: 'a.txt' }), null, 'call 4: quiet');
  assert.equal(guardCall(s, 'file_read', { path: 'a.txt' }), null, 'call 5: quiet');
  const v6 = guardCall(s, 'file_read', { path: 'a.txt' });
  assert.ok(v6 && v6.note === 'identical ×6: file_read', 'call 6 nudges again');
  assert.equal(STALL_GUARD_IDENTICAL_CALL_THRESHOLD, 3);
});

test('a different call resets the streak; key order does not break it', () => {
  const s = newGuardState();
  guardCall(s, 't', { a: 1, b: 2 });
  guardCall(s, 't', { b: 2, a: 1 });
  const v = guardCall(s, 't', { a: 1, b: 2 });
  assert.ok(v && v.note === 'identical ×3: t', 'key order preserved the streak');
  const s2 = newGuardState();
  guardCall(s2, 't', { a: 1 });
  guardCall(s2, 't', { a: 1 });
  guardCall(s2, 't', { a: 2 });
  assert.equal(guardCall(s2, 't', { a: 2 }), null, 'streak reset by the different call');
});

test('cycles of period 2–4 nudge once per pattern; a varied sequence never does', () => {
  const cycle = (pattern: string[]): ReturnType<typeof guardCall>[] => {
    const s = newGuardState();
    const out: ReturnType<typeof guardCall>[] = [];
    for (let rep = 0; rep < 2; rep++) for (const n of pattern) out.push(guardCall(s, n, {}));
    return out;
  };
  const p2 = cycle(['alpha', 'beta']);
  assert.ok(p2[3], 'A,B,A,B nudges on the closing B');
  assert.ok(p2[3]!.nudge.includes('2-step cycle of tool calls (alpha → beta)'));
  assert.equal(p2[3]!.note, 'cycle p2: alpha → beta');
  assert.equal(p2[2], null);

  const p3 = cycle(['a', 'b', 'c']);
  assert.ok(p3[5] && p3[5]!.note === 'cycle p3: a → b → c');
  const p4 = cycle(['w', 'x', 'y', 'z']);
  assert.ok(p4[7] && p4[7]!.note === 'cycle p4: w → x → y → z');

  // continuing the same cycle does not re-nudge
  const s = newGuardState();
  const sleeps: (ReturnType<typeof guardCall>)[] = [];
  for (const n of ['alpha', 'beta', 'alpha', 'beta', 'alpha', 'beta']) sleeps.push(guardCall(s, n, {}));
  assert.ok(sleeps[3]);
  assert.equal(sleeps[4], null);
  assert.equal(sleeps[5], null, 'the warned pattern stays quiet');

  // varied sequence: never triggers
  const varied = newGuardState();
  for (let i = 0; i < 10; i++) {
    assert.equal(guardCall(varied, 't', { i }), null, `varied call ${i}`);
  }
});

test('engine: same call three times -> the fourth model call carries the nudge and the trail has the guard step', async () => {
  const dir = tmpDir();
  const sent: WireMsg[][] = [];
  let n = 0;
  const chatFn = (async (opts: { messages: WireMsg[] }) => {
    n += 1;
    sent.push(JSON.parse(JSON.stringify(opts.messages)));
    if (n <= 3) return { content: '', facts, toolCalls: [{ id: `c${n}`, name: 'mystery_tool', arguments: '{"path":"secret-file.txt"}' }] } as CallResult;
    return { content: 'done', facts, toolCalls: [] } as CallResult;
  }) as never;
  const out = await runTurn({ cfg: { ...CONFIG_DEFAULTS }, dataDir: dir, chatFn }, { userText: 'go', emit: () => {} });
  assert.equal(out.outcome, 'answered', 'soft guard: the turn still completes');
  assert.equal(sent.length, 4);
  const nudgeOf = (msgs: WireMsg[]): string | undefined =>
    (msgs.find((m) => m.role === 'system' && typeof m.content === 'string' && (m.content as string).includes('change approach'))?.content as string | undefined);
  assert.equal(nudgeOf(sent[0]), undefined, 'first call clean');
  assert.equal(nudgeOf(sent[1]), undefined, 'second call clean');
  assert.equal(nudgeOf(sent[2]), undefined, 'third call clean — the guard fires after it');
  const nudge = nudgeOf(sent[3]);
  assert.ok(nudge && nudge.includes('You have called mystery_tool with the same arguments 3 times'), 'the fourth call carries the nudge');
  assert.ok(!nudge!.includes('secret-file.txt'), 'argument values never ride the nudge');
  // the nudge sits before the history, after the hook blocks
  const firstUser = sent[3].findIndex((m) => m.role === 'user');
  const nudgeIdx = sent[3].findIndex((m) => m.role === 'system' && typeof m.content === 'string' && (m.content as string).includes('change approach'));
  assert.ok(nudgeIdx > 0 && nudgeIdx < firstUser, 'nudge sits between context and history');
  const rec = new TrailStore(dir, 500).readAll().find((r) => r.turnId === out.turnId && r.state === 'finished')!;
  const guardSteps = rec.steps.filter((s) => s.kind === 'guard');
  assert.equal(guardSteps.length, 1);
  assert.equal(guardSteps[0].note, 'identical ×3: mystery_tool');
  assert.equal(guardSteps[0].tool, 'mystery_tool');
});

test('engine: a varied sequence never nudges and lands no guard step', async () => {
  const dir = tmpDir();
  const sent: WireMsg[][] = [];
  let n = 0;
  const chatFn = (async (opts: { messages: WireMsg[] }) => {
    n += 1;
    sent.push(JSON.parse(JSON.stringify(opts.messages)));
    if (n <= 4) return { content: '', facts, toolCalls: [{ id: `c${n}`, name: 'mystery_tool', arguments: JSON.stringify({ n }) }] } as CallResult;
    return { content: 'done', facts, toolCalls: [] } as CallResult;
  }) as never;
  const out = await runTurn({ cfg: { ...CONFIG_DEFAULTS }, dataDir: dir, chatFn }, { userText: 'go', emit: () => {} });
  assert.equal(out.outcome, 'answered');
  assert.equal(sent.length, 5);
  for (const msgs of sent) {
    assert.ok(!msgs.some((m) => m.role === 'system' && typeof m.content === 'string' && (m.content as string).includes('change approach')), 'no nudge anywhere');
  }
  const rec = new TrailStore(dir, 500).readAll().find((r) => r.turnId === out.turnId && r.state === 'finished')!;
  assert.equal(rec.steps.filter((s) => s.kind === 'guard').length, 0);
});

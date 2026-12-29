// Parallel safe-tool dispatch (0.87.0): read-only tools marked `parallel`
// run as a bounded pool inside one model tool-call batch; everything else
// (writers, gated tools, unknown tools, singletons) stays serial in model
// order. planToolRuns is the pure scheduler; the integration cases prove
// the engine commits steps, hooks and tool messages in model order.
import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runTurn, planToolRuns, PreparedToolCall } from '../src/engine';
import { TOOLS, ToolManifest, toolByName } from '../src/tools';
import { loadSession } from '../src/sessions';
import { TrailStore } from '../src/trail';
import { CONFIG_DEFAULTS, loadConfig } from '../src/config';
import { GateBroker } from '../src/gate';
import { setActiveHost } from '../src/modules';
import { CallResult } from '../src/provider';
import { TurnEvent } from '../src/types';

const facts = { ttftMs: 10, generationMs: 5, promptTokens: 50, cachedTokens: 0, completionTokens: 7, providerHost: 'test', httpStatus: 200 };

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-par-'));
}

const prep = (name: string, id = name): PreparedToolCall => ({
  tc: { id, name, arguments: '{}' },
  manifest: toolByName(name) ?? null,
  args: {},
});

// --- planToolRuns: the pure scheduler -------------------------------------

test('planToolRuns: consecutive parallel-marked calls become one parallel run', () => {
  const runs = planToolRuns([prep('file_read', 'a'), prep('file_list', 'b'), prep('view_image', 'c')]);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].parallel, true);
  assert.deepEqual(runs[0].calls.map((c) => c.tc.id), ['a', 'b', 'c']);
});

test('planToolRuns: a gated call splits parallel runs and stays serial itself', () => {
  const runs = planToolRuns([prep('file_read', 'a'), prep('file_read', 'b'), prep('file_delete', 'd'), prep('file_list', 'c'), prep('file_read', 'e')]);
  assert.deepEqual(runs.map((r) => r.parallel), [true, false, true]);
  assert.deepEqual(runs.map((r) => r.calls.length), [2, 1, 2]);
  assert.equal(runs[1].calls[0].tc.id, 'd');
});

test('planToolRuns: an unknown tool is never parallel and order is preserved', () => {
  const runs = planToolRuns([prep('file_read', 'a'), prep('bogus_tool', 'x'), prep('file_read', 'b')]);
  assert.deepEqual(runs.map((r) => r.parallel), [false]);
  assert.deepEqual(runs[0].calls.map((c) => c.tc.id), ['a', 'x', 'b']);
  assert.equal(runs[0].calls[1].manifest, null);
});

test('planToolRuns: a singleton parallel call is a sequential run, not a parallel one', () => {
  const runs = planToolRuns([prep('file_read', 'a')]);
  assert.deepEqual(runs.map((r) => r.parallel), [false]);
  assert.equal(runs[0].calls.length, 1);
});

test('planToolRuns: file_write is a barrier even though its risk is safe', () => {
  const runs = planToolRuns([prep('file_read', 'a'), prep('file_write', 'w'), prep('file_read', 'b')]);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].parallel, false);
  assert.deepEqual(runs[0].calls.map((c) => c.tc.id), ['a', 'w', 'b']);
});

test('only the read-only core tools carry parallel: true', () => {
  for (const name of ['file_read', 'file_list', 'web_read', 'view_image', 'screenshot']) {
    assert.equal(toolByName(name)?.parallel, true, `${name} should be parallel`);
  }
  for (const name of ['file_write', 'file_delete', 'run_code', 'sleep', 'module_scaffold', 'dashboard_add_tile']) {
    assert.notEqual(toolByName(name)?.parallel, true, `${name} must stay serial`);
  }
});

test('toolParallelMax defaults to 4 and config.json overrides it clamped to 1–16', () => {
  assert.equal(CONFIG_DEFAULTS.toolParallelMax, 4);
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ toolParallelMax: 99 }));
  assert.equal(loadConfig(dir).toolParallelMax, 16);
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ toolParallelMax: 2 }));
  assert.equal(loadConfig(dir).toolParallelMax, 2);
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({}));
  assert.equal(loadConfig(dir).toolParallelMax, 4);
});

// --- integration with the real engine -------------------------------------

test('two file_read calls in one model batch commit in model order with both dispatch steps in the trail', async () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'a.txt'), 'alpha');
  fs.writeFileSync(path.join(dir, 'b.txt'), 'beta');
  let call = 0;
  const chatFn = (async () => {
    call += 1;
    if (call === 1) {
      return {
        content: '', facts,
        toolCalls: [
          { id: 'r1', name: 'file_read', arguments: JSON.stringify({ path: 'a.txt' }) },
          { id: 'r2', name: 'file_read', arguments: JSON.stringify({ path: 'b.txt' }) },
        ],
      } as CallResult;
    }
    return { content: 'done', facts, toolCalls: [] } as CallResult;
  }) as never;
  const events: TurnEvent[] = [];
  const result = await runTurn({ cfg: { ...CONFIG_DEFAULTS }, dataDir: dir, chatFn }, { userText: 'read both', emit: (e) => events.push(e) });
  assert.equal(result.outcome, 'answered');
  const session = loadSession(dir, result.sessionId);
  assert.deepEqual(session.history.map((m) => m.role), ['user', 'assistant', 'tool', 'tool', 'assistant']);
  assert.equal(session.history[2].tool_call_id, 'r1');
  assert.equal(session.history[2].content, 'alpha');
  assert.equal(session.history[3].tool_call_id, 'r2');
  assert.equal(session.history[3].content, 'beta');
  const finished = new TrailStore(dir, 500).readAll().find((r) => r.state === 'finished');
  assert.ok(finished);
  const dispatches = finished.steps.filter((s) => s.kind === 'dispatch');
  assert.equal(dispatches.length, 2);
  assert.ok(dispatches.every((s) => s.tool === 'file_read' && s.status === 'ok'));
  const starts = events.filter((e) => e.type === 'dispatch-start');
  assert.deepEqual(new Set(starts.map((e) => (e as { callId: string }).callId)), new Set(['r1', 'r2']));
});

test('a parallel run overlaps async calls, never exceeds toolParallelMax, and still commits in model order', async () => {
  let active = 0;
  let maxActive = 0;
  const slow: ToolManifest = {
    name: 'probe_slow', description: 'test-only slow tool', parameters: { type: 'object', properties: {} },
    risk: 'safe', parallel: true, timeoutMs: 2000,
    execute: async (args) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 60));
      active -= 1;
      return `slow:${String(args.tag)}`;
    },
  };
  TOOLS.push(slow);
  try {
    const dir = tmpDir();
    let call = 0;
    const chatFn = (async () => {
      call += 1;
      if (call === 1) {
        return {
          content: '', facts,
          toolCalls: ['s1', 's2', 's3', 's4', 's5'].map((id) => ({ id, name: 'probe_slow', arguments: JSON.stringify({ tag: id }) })),
        } as CallResult;
      }
      return { content: 'done', facts, toolCalls: [] } as CallResult;
    }) as never;
    const started = Date.now();
    const result = await runTurn({ cfg: { ...CONFIG_DEFAULTS, toolParallelMax: 2 }, dataDir: dir, chatFn }, { userText: 'go', emit: () => {} });
    const elapsed = Date.now() - started;
    assert.equal(result.outcome, 'answered');
    assert.equal(maxActive, 2, 'the pool must cap concurrency at toolParallelMax');
    assert.ok(elapsed < 290, `5 calls at 60ms serial would take >= 300ms; took ${elapsed}ms`);
    const session = loadSession(dir, result.sessionId);
    assert.deepEqual(session.history.filter((m) => m.role === 'tool').map((m) => m.content), ['slow:s1', 'slow:s2', 'slow:s3', 'slow:s4', 'slow:s5']);
  } finally {
    TOOLS.pop();
  }
});

test('a gated call holds first, the read behind it waits, and both commit in model order after the decision', async () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'victim.txt'), 'x');
  fs.writeFileSync(path.join(dir, 'keep.txt'), 'keep');
  let call = 0;
  const chatFn = (async () => {
    call += 1;
    if (call === 1) {
      return {
        content: '', facts,
        toolCalls: [
          { id: 'd1', name: 'file_delete', arguments: JSON.stringify({ path: 'victim.txt' }) },
          { id: 'r1', name: 'file_read', arguments: JSON.stringify({ path: 'keep.txt' }) },
        ],
      } as CallResult;
    }
    return { content: 'done', facts, toolCalls: [] } as CallResult;
  }) as never;
  const gate = new GateBroker();
  const events: TurnEvent[] = [];
  const turn = runTurn({ cfg: { ...CONFIG_DEFAULTS }, dataDir: dir, chatFn, gate }, { userText: 'delete then read', emit: (e) => events.push(e) });
  for (let i = 0; i < 200 && gate.list().length === 0; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(gate.list().length, 1);
  assert.equal(gate.list()[0].tool, 'file_delete');
  // Give a wrongly-parallel read time to start — it must not.
  await new Promise((r) => setTimeout(r, 40));
  const startsWhileHeld = events.filter((e) => e.type === 'dispatch-start').map((e) => (e as { tool: string }).tool);
  assert.deepEqual(startsWhileHeld, ['file_delete']);
  const turnStart = events.find((e) => e.type === 'turn-start') as { sessionId: string };
  const mid = loadSession(dir, turnStart.sessionId);
  assert.deepEqual(mid.history.map((m) => m.role), ['user', 'assistant']);
  gate.decide(gate.list()[0].callId, true);
  const result = await turn;
  assert.equal(result.outcome, 'answered');
  const session = loadSession(dir, result.sessionId);
  assert.deepEqual(session.history.map((m) => m.role), ['user', 'assistant', 'tool', 'tool', 'assistant']);
  assert.equal(session.history[2].tool_call_id, 'd1');
  assert.match(session.history[2].content, /deleted victim\.txt/);
  assert.equal(session.history[3].tool_call_id, 'r1');
  assert.equal(session.history[3].content, 'keep');
  const finished = new TrailStore(dir, 500).readAll().find((r) => r.state === 'finished');
  assert.ok(finished);
  assert.deepEqual(finished.steps.filter((s) => s.kind === 'dispatch').map((s) => s.tool), ['file_delete', 'file_read']);
});

test('dispatch:pre hooks run in model order before execution and dispatch:post hooks in model order at commit', async () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'a.txt'), 'alpha');
  fs.writeFileSync(path.join(dir, 'b.txt'), 'beta');
  const seen: string[] = [];
  setActiveHost({
    runPromptHooks: async () => ({ appended: [], steps: [] }),
    runDispatchHooks: async (point: string, ctx: { tool: string; args: Record<string, unknown> }) => {
      seen.push(`${point}:${ctx.tool}:${String(ctx.args.path)}`);
      return { appended: [], steps: [{ kind: 'hook' as const, ts: Date.now(), module: 'test/rec', hook: point, status: 'ok', durationMs: 0, note: ctx.tool }] };
    },
  } as never);
  try {
    let call = 0;
    const chatFn = (async () => {
      call += 1;
      if (call === 1) {
        return {
          content: '', facts,
          toolCalls: [
            { id: 'r1', name: 'file_read', arguments: JSON.stringify({ path: 'a.txt' }) },
            { id: 'r2', name: 'file_read', arguments: JSON.stringify({ path: 'b.txt' }) },
          ],
        } as CallResult;
      }
      return { content: 'done', facts, toolCalls: [] } as CallResult;
    }) as never;
    const result = await runTurn({ cfg: { ...CONFIG_DEFAULTS }, dataDir: dir, chatFn }, { userText: 'hooks', emit: () => {} });
    assert.equal(result.outcome, 'answered');
    assert.deepEqual(seen, [
      'dispatch:pre:file_read:a.txt', 'dispatch:pre:file_read:b.txt',
      'dispatch:post:file_read:a.txt', 'dispatch:post:file_read:b.txt',
    ]);
    const finished = new TrailStore(dir, 500).readAll().find((r) => r.state === 'finished');
    assert.ok(finished);
    const hookSteps = finished.steps.filter((s) => s.kind === 'hook' && s.module === 'test/rec').map((s) => `${s.hook}:${s.note}`);
    assert.deepEqual(hookSteps, ['dispatch:pre:file_read', 'dispatch:pre:file_read', 'dispatch:post:file_read', 'dispatch:post:file_read']);
  } finally {
    setActiveHost(null);
  }
});

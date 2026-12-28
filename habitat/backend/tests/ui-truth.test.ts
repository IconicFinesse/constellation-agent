// Live UI truth pass (0.93.0, item 7) — backend half: dispatch-start carries
// a compact argsSummary for live cards, and GET /api/sessions/:id/usage
// serves the trail's recorded ModelCallFacts for the footer's truth line.
import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { AddressInfo } from 'net';
import { runTurn } from '../src/engine';
import { argsSummary } from '../src/dispatch';
import { TrailStore } from '../src/trail';
import { CONFIG_DEFAULTS } from '../src/config';
import { TrailRecord, TurnEvent } from '../src/types';
import { CallResult } from '../src/provider';
import { createServer } from '../src/server';
import { ToolManifest, TOOLS } from '../src/tools';

const facts = { ttftMs: 120, generationMs: 1080, promptTokens: 42000, cachedTokens: 36600, completionTokens: 300, providerHost: 'test', httpStatus: 200, finishReason: 'stop', attempts: 1 };

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-ui-'));
}

test('argsSummary picks the first of path/file/query/name/url/command, else the first string, clipped at 120', () => {
  assert.equal(argsSummary({ path: 'notes/a.txt', content: 'x' }), 'notes/a.txt');
  assert.equal(argsSummary({ file: 'b.md', query: 'q' }), 'b.md');
  assert.equal(argsSummary({ query: 'find me' }), 'find me');
  assert.equal(argsSummary({ name: 'probe' }), 'probe');
  assert.equal(argsSummary({ url: 'https://example.test/x' }), 'https://example.test/x');
  assert.equal(argsSummary({ command: 'ls -la' }), 'ls -la');
  assert.equal(argsSummary({ other: 'fallback value' }), 'fallback value');
  assert.equal(argsSummary({}), '');
  assert.equal(argsSummary({ path: 'p'.repeat(300) }).length, 120, 'clipped');
});

test('a runTurn dispatch-start event carries the argsSummary for its tool call', async () => {
  const dir = tmpDir();
  const probe: ToolManifest = {
    name: 'probe_summary', description: 'test-only tool', parameters: { type: 'object', properties: {} },
    risk: 'safe', timeoutMs: 1000,
    execute: async () => 'ok',
  };
  TOOLS.push(probe);
  try {
    let call = 0;
    const chatFn = (async () => {
      call++;
      if (call === 1) return { content: '', facts, toolCalls: [{ id: 'c1', name: 'probe_summary', arguments: JSON.stringify({ path: 'notes/a.txt' }) }] } as CallResult;
      return { content: 'done', facts, toolCalls: [] } as CallResult;
    }) as never;
    const events: TurnEvent[] = [];
    await runTurn({ cfg: { ...CONFIG_DEFAULTS }, dataDir: dir, chatFn }, { userText: 'go', emit: (ev) => events.push(ev) });
    const start = events.find((e) => e.type === 'dispatch-start') as Extract<TurnEvent, { type: 'dispatch-start' }> | undefined;
    assert.ok(start, 'dispatch-start emitted');
    assert.equal(start.argsSummary, 'notes/a.txt');
    const disp = events.find((e) => e.type === 'dispatch') as { durationMs?: number } | undefined;
    assert.ok(typeof disp?.durationMs === 'number' && disp.durationMs >= 0, 'dispatch carries durationMs');
  } finally {
    const i = TOOLS.indexOf(probe);
    if (i >= 0) TOOLS.splice(i, 1);
  }
});

test('GET /api/sessions/:id/usage serves the last recorded call facts, tokens and contextWindow', async () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ contextWindow: 512000, runnerUrl: 'http://127.0.0.1:9' }));
  const trail = new TrailStore(dir, 500);
  const base: TrailRecord = { turnId: 't1', sessionId: 's-usage', state: 'started', startedTs: 1, endedTs: null, outcome: null, model: 'm', iterations: 0, prefixDigest: 'x', steps: [] };
  trail.append(base);
  trail.append({ ...base, state: 'finished', endedTs: 2, outcome: 'answered', iterations: 1, tokens: 42300, steps: [{ kind: 'assistant-turn', ts: 2, call: facts }] });
  // a different session's record must not leak in
  trail.append({ ...base, turnId: 't2', sessionId: 's-other', state: 'finished', endedTs: 3, outcome: 'answered', iterations: 1, tokens: 1, steps: [] });
  const server = createServer(dir);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  try {
    const setup = await fetch(`http://127.0.0.1:${port}/api/auth/setup`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'ui-pw-12345' }),
    });
    const { token } = (await setup.json()) as { token: string };
    const res = await fetch(`http://127.0.0.1:${port}/api/sessions/s-usage/usage`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { ok: boolean; sessionId: string; contextWindow: number; lastTokens: number | null; turns: number; lastCall: typeof facts | null };
    assert.equal(body.ok, true);
    assert.equal(body.sessionId, 's-usage');
    assert.equal(body.contextWindow, 512000);
    assert.equal(body.lastTokens, 42300);
    assert.equal(body.turns, 1);
    assert.equal(body.lastCall?.promptTokens, 42000);
    assert.equal(body.lastCall?.cachedTokens, 36600);
    // an unknown session answers honestly with nulls, not a 404
    const empty = await fetch(`http://127.0.0.1:${port}/api/sessions/s-nope/usage`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(empty.status, 200);
    const emptyBody = (await empty.json()) as { lastCall: unknown; lastTokens: unknown; turns: number };
    assert.equal(emptyBody.lastCall, null);
    assert.equal(emptyBody.lastTokens, null);
    assert.equal(emptyBody.turns, 0);
  } finally {
    server.close();
    server.closeAllConnections?.();
  }
});

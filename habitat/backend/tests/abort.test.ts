// Abort semantics + per-session turn lock (0.92.0, item 6).
// A Stop is a typed AbortError — never a regex on the message. It races a
// running tool, ends a streaming call, and still waits for a pending hold's
// decision before ending the turn stopped. One turn at a time per session.
import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { AddressInfo } from 'net';
import { runTurn } from '../src/engine';
import { dispatchTool, TOOL_STOPPED_TEXT } from '../src/dispatch';
import { AbortError } from '../src/errors';
import { ToolManifest, TOOLS } from '../src/tools';
import { GateBroker } from '../src/gate';
import { CONFIG_DEFAULTS } from '../src/config';
import { TrailStore } from '../src/trail';
import { loadSession } from '../src/sessions';
import { TurnEvent } from '../src/types';
import { CallResult, storeProviderKey } from '../src/provider';
import { createServer } from '../src/server';

const facts = { ttftMs: 10, generationMs: 5, promptTokens: 50, cachedTokens: 0, completionTokens: 7, providerHost: 'test', httpStatus: 200, finishReason: 'stop', attempts: 1 };

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-abort-'));
}

const noopEvents = { onDispatchStart: () => {}, onHold: () => {}, onHoldReleased: () => {}, onDispatch: () => {} };

function slowTool(name: string, onExecute: () => void): ToolManifest {
  return {
    name,
    description: 'test-only slow tool',
    parameters: { type: 'object', properties: {} },
    risk: 'safe',
    timeoutMs: 60_000,
    execute: () => new Promise<string>((resolve) => { onExecute(); setTimeout(() => resolve('late result'), 5_000); }),
  };
}

test('a Stop races a slow tool: status stopped, the typed text, nothing hangs until timeout', async () => {
  const dir = tmpDir();
  const ctl = new AbortController();
  let started!: () => void;
  const startedP = new Promise<void>((r) => { started = r; });
  const slow = slowTool('probe_abort_slow', () => started());
  const pending = dispatchTool(slow, 'c1', 't1', 's1', {}, { dataDir: dir, signal: ctl.signal }, new GateBroker(), noopEvents);
  await startedP; // deterministic: the tool really is running
  ctl.abort();
  const out = await pending;
  assert.equal(out.resultText, TOOL_STOPPED_TEXT);
  const step = out.steps.find((s) => s.kind === 'dispatch');
  assert.equal(step?.status, 'stopped');
});

test('an already-aborted signal never starts the tool', async () => {
  const dir = tmpDir();
  const ctl = new AbortController();
  ctl.abort();
  let executed = false;
  const slow = slowTool('probe_abort_never', () => { executed = true; });
  const out = await dispatchTool(slow, 'c2', 't1', 's1', {}, { dataDir: dir, signal: ctl.signal }, new GateBroker(), noopEvents);
  assert.equal(executed, false, 'execute was never invoked');
  assert.equal(out.steps.find((s) => s.kind === 'dispatch')?.status, 'stopped');
  assert.equal(out.resultText, TOOL_STOPPED_TEXT);
});

test('abort during a slow tool: the tool result is stopped and the turn ends stopped', async () => {
  const dir = tmpDir();
  const ctl = new AbortController();
  let started!: () => void;
  const startedP = new Promise<void>((r) => { started = r; });
  const probe = slowTool('probe_abort_turn', () => started());
  TOOLS.push(probe);
  try {
    const chatFn = (async () => ({
      content: '', facts,
      toolCalls: [{ id: 'c3', name: 'probe_abort_turn', arguments: '{}' }],
    }) as CallResult) as never;
    const events: TurnEvent[] = [];
    const turn = runTurn(
      { cfg: { ...CONFIG_DEFAULTS }, dataDir: dir, chatFn },
      { userText: 'run it', signal: ctl.signal, emit: (ev) => events.push(ev) },
    );
    await startedP; // deterministic: the tool really is running (async prologue no longer sleeps)
    ctl.abort();
    const result = await turn;
    assert.equal(result.outcome, 'stopped');
    const session = loadSession(dir, result.sessionId);
    const toolMsg = session.history.filter((m) => m.role === 'tool').pop();
    assert.equal(toolMsg?.content, TOOL_STOPPED_TEXT);
    const finished = new TrailStore(dir, 500).readAll().find((r) => r.turnId === result.turnId && r.state === 'finished');
    assert.ok(finished?.steps.some((s) => s.kind === 'dispatch' && s.tool === 'probe_abort_turn' && s.status === 'stopped'));
    const dispatchEv = events.find((e) => e.type === 'dispatch') as { status?: string } | undefined;
    assert.equal(dispatchEv?.status, 'stopped');
    const end = events.find((e) => e.type === 'turn-end') as Extract<TurnEvent, { type: 'turn-end' }>;
    assert.equal(end.outcome, 'stopped');
    assert.equal('error' in end, false, 'a stop is not an error');
  } finally {
    const i = TOOLS.indexOf(probe);
    if (i >= 0) TOOLS.splice(i, 1);
  }
});

test('a Stop while streaming is stopped (typed AbortError); a provider error that merely says "abort" stays an error', async () => {
  const dir = tmpDir();
  const ctl = new AbortController();
  const streamStop = (async () => { throw new AbortError('call aborted'); }) as never;
  const stopped = await runTurn(
    { cfg: { ...CONFIG_DEFAULTS }, dataDir: dir, chatFn: streamStop },
    { userText: 'hi', signal: ctl.signal, emit: () => {} },
  );
  assert.equal(stopped.outcome, 'stopped');
  // plain Error whose message contains "abort" is NOT a Stop any more
  const events: TurnEvent[] = [];
  const plain = (async () => { throw new Error('provider returned HTTP 400: abort not permitted'); }) as never;
  const errored = await runTurn(
    { cfg: { ...CONFIG_DEFAULTS }, dataDir: dir, chatFn: plain },
    { userText: 'hi', emit: (ev) => events.push(ev) },
  );
  assert.equal(errored.outcome, 'error');
  const end = events.find((e) => e.type === 'turn-end') as Extract<TurnEvent, { type: 'turn-end' }>;
  assert.equal(end.error, 'provider returned HTTP 400: abort not permitted');
});

test('a second concurrent turn on the same session is refused at once; the first is untouched', async () => {
  // fake provider: each request parks until its release is called
  const pending: (() => void)[] = [];
  const provider = http.createServer((req, res) => {
    req.on('data', () => {});
    req.on('end', () => {
      pending.push(() => {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'slow ok' }, finish_reason: 'stop' }] })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
      });
    });
  });
  await new Promise<void>((r) => provider.listen(0, '127.0.0.1', r));
  const providerPort = (provider.address() as AddressInfo).port;
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ providerUrl: `http://127.0.0.1:${providerPort}/v1/chat`, model: 'm', contextWindow: 0 }));
  assert.equal(storeProviderKey(dir, 'test-key-123456'), true);
  const server = createServer(dir);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  try {
    const setup = await fetch(`http://127.0.0.1:${port}/api/auth/setup`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'lock-pw-1234' }),
    });
    const { token } = (await setup.json()) as { token: string };
    const auth = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
    const chat = (message: string) => fetch(`http://127.0.0.1:${port}/api/chat`, {
      method: 'POST', headers: auth, body: JSON.stringify({ message, sessionId: 's-lock' }),
    });
    // turn 1 starts and parks on the fake provider
    const first = chat('one');
    for (let i = 0; i < 150 && pending.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(pending.length, 1, 'the first turn reached the provider');
    // turn 2: same session, concurrent — immediate busy error, never queued
    const second = await chat('two');
    const secondBody = await second.text();
    assert.ok(secondBody.includes('a turn is already running on this session'), 'the busy error rides the stream');
    assert.ok(secondBody.includes('"outcome":"error"'));
    assert.equal(pending.length, 1, 'the refused turn never reached the provider');
    // release the provider; turn 1 finishes normally
    pending[0]();
    const firstBody = await (await first).text();
    assert.ok(firstBody.includes('slow ok'), 'the first turn completed');
    assert.ok(firstBody.includes('"outcome":"answered"'));
    // the lock is released: a follow-up turn on the same session runs
    const third = chat('three');
    for (let i = 0; i < 150 && pending.length < 2; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(pending.length, 2, 'the follow-up turn reached the provider — the lock was released');
    pending[1]();
    const thirdBody = await (await third).text();
    assert.ok(thirdBody.includes('"outcome":"answered"'));
  } finally {
    server.close();
    server.closeAllConnections?.();
    provider.close();
    provider.closeAllConnections?.();
  }
});

// Slash commands (0.101.0): one catalog (GET /api/commands), /nudge as a
// turn whose record row is `/nudge` but whose wire is a system instruction,
// and /compact as a forced run of the same compactHistory the loop uses.
import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { AddressInfo } from 'net';
import { runTurn } from '../src/engine';
import { CONFIG_DEFAULTS } from '../src/config';
import { CallResult, storeProviderKey } from '../src/provider';
import { createServer } from '../src/server';
import { TrailStore } from '../src/trail';
import { CORE_COMMANDS, parseSlash, findCommand, commandForChat } from '../src/commands';
import { NUDGE_INSTRUCTION } from '../src/prefix';
import { TurnEvent } from '../src/types';

const facts = { ttftMs: 10, generationMs: 20, promptTokens: 100, cachedTokens: 0, completionTokens: 20, providerHost: 'test', httpStatus: 200, finishReason: 'stop', attempts: 1 };

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-cmd-'));
}

function writeSession(dir: string, id: string, history: unknown[]): void {
  fs.mkdirSync(path.join(dir, 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'sessions', `${id}.json`), JSON.stringify({ id, createdTs: Date.now(), history }));
}

const pair = (n: number): unknown[] => {
  const out: unknown[] = [];
  for (let i = 0; i < n; i++) {
    out.push({ role: 'user', content: `question ${i} "quoted"` });
    out.push({ role: 'assistant', content: `answer ${i}` });
  }
  return out;
};

test('the catalog lists the 7 core commands; parseSlash only takes a leading slash', () => {
  assert.deepEqual(CORE_COMMANDS.map((c) => c.name), ['nudge', 'retry', 'stop', 'new', 'compact', 'usage', 'help']);
  assert.equal(findCommand('/NUDGE')?.kind, 'turn');
  assert.deepEqual(parseSlash('/nudge'), { name: 'nudge', rest: '' });
  assert.deepEqual(parseSlash('/nudge  please'), { name: 'nudge', rest: 'please' });
  assert.equal(parseSlash('hi /nudge'), null, 'a slash after text is not a command');
  assert.equal(parseSlash('/'), null);
  assert.equal(commandForChat('nudge')?.name, 'nudge');
  assert.equal(commandForChat('compact'), null, 'only turn commands start a turn');
  assert.equal(commandForChat(42), null);
});

test('a /nudge turn records the row but the wire carries the system instruction, never the literal text', async () => {
  const dir = tmpDir();
  writeSession(dir, 's-nudge', [{ role: 'user', content: 'earlier question' }, { role: 'assistant', content: 'earlier answer' }]);
  const sent: { role: string; content: string }[][] = [];
  const chatFn = (async (opts: { messages: { role: string; content: string }[] }) => {
    sent.push(JSON.parse(JSON.stringify(opts.messages)));
    return { content: 'continuing the work', facts, toolCalls: [] } as unknown as CallResult;
  }) as never;
  const out = await runTurn({ cfg: { ...CONFIG_DEFAULTS }, dataDir: dir, chatFn }, { sessionId: 's-nudge', userText: '/nudge', command: 'nudge', emit: () => {} });
  assert.equal(out.outcome, 'answered');
  assert.equal(out.reply, 'continuing the work');
  const wire = sent[0];
  assert.ok(wire.some((m) => m.role === 'system' && m.content === NUDGE_INSTRUCTION), 'the wire carries the nudge instruction as a system message');
  assert.ok(!wire.some((m) => m.role === 'user' && m.content === '/nudge'), 'the literal /nudge text never reaches the model as a user message');
  const session = JSON.parse(fs.readFileSync(path.join(dir, 'sessions', 's-nudge.json'), 'utf8'));
  const row = session.history.find((m: { command?: string }) => m.command === 'nudge');
  assert.ok(row, 'the record keeps the command row');
  assert.equal(row.role, 'user');
  assert.equal(row.content, '/nudge');
  assert.equal(session.history[session.history.length - 1].content, 'continuing the work');
  const rec = new TrailStore(dir, 500).readAll().find((r) => r.turnId === out.turnId && r.state === 'finished')!;
  assert.equal(rec.command, 'nudge');
  assert.ok(rec.steps.some((s) => s.kind === 'hook' && s.module === 'core/command' && s.hook === 'nudge'));
});

test('the stored /nudge row stays a system instruction on later turns too', async () => {
  const dir = tmpDir();
  writeSession(dir, 's-nudge2', [
    { role: 'user', content: 'q' },
    { role: 'assistant', content: 'a' },
    { role: 'user', content: '/nudge', command: 'nudge' },
    { role: 'assistant', content: 'kept going' },
  ]);
  const sent: { role: string; content: string }[][] = [];
  const chatFn = (async (opts: { messages: { role: string; content: string }[] }) => {
    sent.push(JSON.parse(JSON.stringify(opts.messages)));
    return { content: 'next answer', facts, toolCalls: [] } as unknown as CallResult;
  }) as never;
  await runTurn({ cfg: { ...CONFIG_DEFAULTS }, dataDir: dir, chatFn }, { sessionId: 's-nudge2', userText: 'next question', emit: () => {} });
  const wire = sent[0];
  assert.ok(wire.some((m) => m.role === 'system' && m.content === NUDGE_INSTRUCTION));
  assert.ok(!wire.some((m) => m.role === 'user' && m.content === '/nudge'));
});

test('a /nudge on an empty session is an honest turn error, not an empty start', async () => {
  const dir = tmpDir();
  const events: TurnEvent[] = [];
  const chatFn = (async () => ({ content: 'never called', facts, toolCalls: [] }) as unknown as CallResult) as never;
  const out = await runTurn({ cfg: { ...CONFIG_DEFAULTS }, dataDir: dir, chatFn }, { sessionId: 's-empty-nudge', userText: '/nudge', command: 'nudge', emit: (ev) => events.push(ev) });
  assert.equal(out.outcome, 'error');
  const end = events.find((e) => e.type === 'turn-end') as { error?: string } | undefined;
  assert.ok(end && typeof end.error === 'string' && end.error.includes('nothing to nudge yet'));
});

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)));
}

async function authFor(port: number, password: string): Promise<{ 'Content-Type': string; Authorization: string }> {
  const setup = await fetch(`http://127.0.0.1:${port}/api/auth/setup`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }),
  });
  const { token } = (await setup.json()) as { token: string };
  return { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
}

test('GET /api/commands serves the catalog; /api/chat accepts nudge and refuses non-turn commands', async () => {
  const provider = http.createServer((req, res) => {
    req.on('data', () => {});
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  const providerPort = await listen(provider);
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ providerUrl: `http://127.0.0.1:${providerPort}/v1/chat`, model: 'm', contextWindow: 0 }));
  assert.equal(storeProviderKey(dir, 'test-key-123456'), true);
  writeSession(dir, 's-web-nudge', [{ role: 'user', content: 'before' }, { role: 'assistant', content: 'answered' }]);
  const server = createServer(dir);
  const port = await listen(server);
  try {
    const auth = await authFor(port, 'lock-pw-1234');
    const cat = await (await fetch(`http://127.0.0.1:${port}/api/commands`, { headers: auth })).json() as { commands: { name: string; kind: string }[] };
    assert.deepEqual(cat.commands.map((c) => c.name), ['nudge', 'retry', 'stop', 'new', 'compact', 'usage', 'help']);
    assert.equal(cat.commands.find((c) => c.name === 'nudge')?.kind, 'turn');
    const chat = async (body: Record<string, unknown>) => fetch(`http://127.0.0.1:${port}/api/chat`, { method: 'POST', headers: auth, body: JSON.stringify(body) });
    const r = await chat({ message: '/nudge', sessionId: 's-web-nudge', command: 'nudge' });
    const body = await r.text();
    assert.equal(r.status, 200);
    assert.ok(body.includes('"outcome":"answered"'));
    const session = JSON.parse(fs.readFileSync(path.join(dir, 'sessions', 's-web-nudge.json'), 'utf8'));
    const rows = session.history.filter((m: { command?: string }) => m.command === 'nudge');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].content, '/nudge');
    const bad = await chat({ message: 'hi', sessionId: 's-web-nudge', command: 'compact' });
    assert.equal(bad.status, 400, 'a non-turn command cannot start a turn through /api/chat');
    const worse = await chat({ message: 'hi', sessionId: 's-web-nudge', command: 'bogus' });
    assert.equal(worse.status, 400);
  } finally {
    server.close();
    server.closeAllConnections?.();
    provider.close();
    provider.closeAllConnections?.();
  }
});

test('POST /api/sessions/:id/compact forces the digest and saves the marker; short history says so', async () => {
  let digestCalls = 0;
  let failDigest = false;
  const provider = http.createServer((req, res) => {
    req.on('data', () => {});
    req.on('end', () => {
      if (failDigest) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'provider down' }));
        return;
      }
      digestCalls += 1;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'DIGEST SUMMARY' }, finish_reason: 'stop' }] })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  const providerPort = await listen(provider);
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ providerUrl: `http://127.0.0.1:${providerPort}/v1/chat`, model: 'm', contextWindow: 0, providerMaxAttempts: 1, providerRetryBaseMs: 1, providerRetryMaxMs: 5 }));
  assert.equal(storeProviderKey(dir, 'test-key-123456'), true);
  writeSession(dir, 's-big', pair(13)); // 26 messages → digest boundary k = 6
  writeSession(dir, 's-short', pair(1)); // 2 messages — nothing past the protected tail
  const server = createServer(dir);
  const port = await listen(server);
  try {
    const auth = await authFor(port, 'lock-pw-1234');
    const compact = (id: string) => fetch(`http://127.0.0.1:${port}/api/sessions/${id}/compact`, { method: 'POST', headers: auth });
    const r1 = await (await compact('s-big')).json() as { ok: boolean; changed: boolean; note: string };
    assert.equal(r1.ok, true);
    assert.equal(r1.changed, true);
    assert.match(r1.note, /compacted 6 messages → digest/);
    assert.equal(digestCalls, 1);
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'sessions', 's-big.json'), 'utf8'));
    assert.equal(saved.compactions.length, 1);
    assert.equal(saved.compactions[0].coversUntil, 6);
    assert.equal(saved.compactions[0].digest, 'DIGEST SUMMARY');
    const r2 = await (await compact('s-big')).json() as { ok: boolean; changed: boolean; note: string };
    assert.equal(r2.changed, false, 'a second force finds nothing new past the tail');
    const rShort = await (await compact('s-short')).json() as { ok: boolean; changed: boolean; note: string };
    assert.equal(rShort.changed, false);
    assert.match(rShort.note, /nothing to compact yet/);
    failDigest = true;
    writeSession(dir, 's-fail', pair(13));
    const rFail = await (await compact('s-fail')).json() as { ok: boolean; changed: boolean; error?: string };
    assert.equal(rFail.ok, false, 'a digest failure is reported, not hidden');
    assert.ok(typeof rFail.error === 'string' && rFail.error.length > 0);
    const untouched = JSON.parse(fs.readFileSync(path.join(dir, 'sessions', 's-fail.json'), 'utf8'));
    assert.equal(untouched.compactions, undefined, 'a failed digest leaves the session untouched');
  } finally {
    server.close();
    server.closeAllConnections?.();
    provider.close();
    provider.closeAllConnections?.();
  }
});

test('window wiring: the palette, the interception and the notes live in the shipped module', () => {
  let dir = __dirname;
  for (let i = 0; i < 6; i++) {
    const mod = path.join(dir, 'modules', '_core', 'agent');
    if (fs.existsSync(path.join(mod, 'store.ts'))) {
      const store = fs.readFileSync(path.join(mod, 'store.ts'), 'utf8');
      const css = fs.readFileSync(path.join(mod, 'style.css'), 'utf8');
      assert.ok(store.includes('function attachCommandPalette('), 'palette function');
      assert.ok(store.includes('attachCommandPalette(this, input)') && store.includes('attachCommandPalette(surface, pillInput)'), 'attached to both composer inputs');
      assert.ok(store.includes("'/api/commands'"), 'catalog fetch');
      assert.ok(store.includes("if (command) payload.command = command;"), 'the command rides the chat payload');
      assert.ok(store.includes("`/api/sessions/${encodeURIComponent(sid)}/compact`"), 'compact route call');
      assert.ok(css.includes('.command-palette') && css.includes('.command-note'), 'palette + note styles');
      return;
    }
    dir = path.dirname(dir);
  }
  assert.fail('agent module source not found from ' + __dirname);
});

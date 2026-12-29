import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { loadSession, saveSession } from '../src/sessions';
import { toolByName } from '../src/tools';
import type { ChatMessage } from '../src/prefix';

function dir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-thread-'));
}

const LONG = 'needle-result\n' + 'q'.repeat(30_000) + '\nneedle-tail';
const history: ChatMessage[] = [
  { role: 'user', content: 'Start the investigation.' },
  { role: 'assistant', content: '', tool_calls: [{ id: 'call-needle-42', type: 'function', function: { name: 'file_read', arguments: '{"path":"evidence.txt"}' } }] },
  { role: 'tool', tool_call_id: 'call-needle-42', content: LONG },
  { role: 'assistant', content: 'Recovered.' },
];

test('thread_search finds covered raw history, reports compacted status and bounds snippets', async () => {
  const dataDir = dir();
  const beforeHistory = JSON.stringify(history);
  saveSession(dataDir, { id: 's-a', createdTs: 1, history, compactions: [{ digest: 'old', coversUntil: 3, createdAt: 1 }] });
  const search = toolByName('thread_search');
  assert.ok(search && search.parallel === true && search.risk === 'safe');
  const raw = await search.execute({ query: 'NEEDLE-result', limit: 1 }, { dataDir, sessionId: 's-a' });
  const body = JSON.parse(typeof raw === 'string' ? raw : raw.text);
  assert.equal(body.returned, 1);
  assert.ok(body.total >= 1);
  assert.equal(body.matches[0].index, 2);
  assert.equal(body.matches[0].status, 'compacted');
  assert.ok(body.matches[0].snippet.length <= 1003, 'snippet is bounded');
  const readRaw = await toolByName('thread_read')!.execute({ start: 2, end: 2 }, { dataDir, sessionId: 's-a' });
  const exact = JSON.parse(typeof readRaw === 'string' ? readRaw : readRaw.text);
  assert.equal(exact.messages[0].message.content, LONG, 'raw history was not elided and is returned byte-exact');
  assert.equal(exact.messages[0].status, 'compacted');
  assert.equal(JSON.stringify(loadSession(dataDir, 's-a').history), beforeHistory, 'retrieval never mutates raw history');
});

test('thread reads are bounded, session-isolated and reject malformed ranges honestly', async () => {
  const dataDir = dir();
  saveSession(dataDir, { id: 's-a', createdTs: 1, history });
  saveSession(dataDir, { id: 's-b', createdTs: 1, history: [{ role: 'user', content: 'only in b secret-token' }] });
  const read = toolByName('thread_read')!;
  const boundedRaw = await read.execute({ start: 0, end: 3 }, { dataDir, sessionId: 's-a' });
  const bounded = JSON.parse(typeof boundedRaw === 'string' ? boundedRaw : boundedRaw.text);
  assert.equal(bounded.returned, 4);
  const noCtx = await read.execute({ start: 0 }, { dataDir });
  assert.match(typeof noCtx === 'string' ? noCtx : noCtx.text, /session/i);
  const negative = await read.execute({ start: -1 }, { dataDir, sessionId: 's-a' });
  assert.match(typeof negative === 'string' ? negative : negative.text, /invalid range/i);
  const outside = await read.execute({ start: 4 }, { dataDir, sessionId: 's-a' });
  assert.match(typeof outside === 'string' ? outside : outside.text, /outside/i);
  const fractional = await read.execute({ start: 0.5 }, { dataDir, sessionId: 's-a' });
  assert.match(typeof fractional === 'string' ? fractional : fractional.text, /integer/i);
  const badRange = await read.execute({ start: 3, end: 1 }, { dataDir, sessionId: 's-a' });
  assert.match(typeof badRange === 'string' ? badRange : badRange.text, /range/i);
  const huge = await read.execute({ start: 0, end: 25 }, { dataDir, sessionId: 's-a' });
  assert.match(typeof huge === 'string' ? huge : huge.text, /20/);
  const isolatedRaw = await toolByName('thread_search')!.execute({ query: 'secret-token' }, { dataDir, sessionId: 's-a' });
  const isolated = JSON.parse(typeof isolatedRaw === 'string' ? isolatedRaw : isolatedRaw.text);
  assert.equal(isolated.returned, 0);
  const injectedRaw = await toolByName('thread_search')!.execute({ query: 'secret-token', sessionId: 's-b' }, { dataDir, sessionId: 's-a' });
  const injected = JSON.parse(typeof injectedRaw === 'string' ? injectedRaw : injectedRaw.text);
  assert.equal(injected.returned, 0, 'a forged sessionId argument is ignored; only ctx.sessionId decides the session');
  const injectedRead = await read.execute({ start: 0, sessionId: 's-b' }, { dataDir, sessionId: 's-a' });
  const readBody = JSON.parse(typeof injectedRead === 'string' ? injectedRead : injectedRead.text);
  assert.equal(readBody.messages[0].message.content, 'Start the investigation.', 'a forged sessionId argument cannot read another session either');
  const callRaw = await toolByName('thread_search')!.execute({ query: 'call-needle-42' }, { dataDir, sessionId: 's-a' });
  const call = JSON.parse(typeof callRaw === 'string' ? callRaw : callRaw.text);
  assert.deepEqual(call.matches.map((m: { index: number }) => m.index), [1, 2], 'the call ID finds both the call row and its tool result');
  const roleRaw = await toolByName('thread_search')!.execute({ query: 'assistant', role: 'assistant' }, { dataDir, sessionId: 's-a' });
  const roleHits = JSON.parse(typeof roleRaw === 'string' ? roleRaw : roleRaw.text);
  assert.equal(roleHits.returned, 2);
  assert.ok(roleHits.matches.every((m: { role: string }) => m.role === 'assistant'), 'role is searchable and exact-role filtered');
  const badRole = await toolByName('thread_search')!.execute({ query: 'x', role: 'wizard' }, { dataDir, sessionId: 's-a' });
  assert.match(typeof badRole === 'string' ? badRole : badRole.text, /role/i);
});

test('thread_search applies default limit, clamps to 1–50 and reports truncation honestly', async () => {
  const dataDir = dir();
  const history: ChatMessage[] = Array.from({ length: 65 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `repeat marker ${i}` }));
  saveSession(dataDir, { id: 's-many', createdTs: 1, history });
  const search = toolByName('thread_search')!;
  const defRaw = await search.execute({ query: 'marker' }, { dataDir, sessionId: 's-many' });
  const def = JSON.parse(typeof defRaw === 'string' ? defRaw : defRaw.text);
  assert.equal(def.returned, 10);
  assert.equal(def.total, 65);
  assert.equal(def.truncated, true);
  const lowRaw = await search.execute({ query: 'marker', limit: -5 }, { dataDir, sessionId: 's-many' });
  assert.equal(JSON.parse(typeof lowRaw === 'string' ? lowRaw : lowRaw.text).returned, 1);
  const highRaw = await search.execute({ query: 'marker', limit: 999 }, { dataDir, sessionId: 's-many' });
  const high = JSON.parse(typeof highRaw === 'string' ? highRaw : highRaw.text);
  assert.equal(high.returned, 50);
  assert.equal(high.limit, 50);
});

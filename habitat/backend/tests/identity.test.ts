import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { IdentityStore, IDENTITY_MAX_CHARS, seedIdentity } from '../src/identity';
import { CONFIG_DEFAULTS } from '../src/config';
import { CallResult } from '../src/provider';
import { IDENTITY_V1 } from '../src/prefix';
import { runTurn } from '../src/engine';
import { TrailStore } from '../src/trail';
import { createServer } from '../src/server';
import type { AddressInfo } from 'node:net';
import { flushVersioning, isTrackedPath, previewTravel, readVersionLogDetailed, revertCommit, travelTo } from '../src/versioning';

function tmpL2(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-identity-'));
}

test('identity store: missing files are empty, writes round-trip exactly, and limits leave old bytes intact', () => {
  const l2 = tmpL2();
  const store = new IdentityStore(l2);
  const missing = store.read('soul');
  assert.equal(missing.content, '');
  assert.equal(missing.chars, 0);
  assert.equal(missing.truncated, false);
  assert.equal(missing.name, 'soul.md');

  const original = '# Soul\r\n\r\n- Exact UTF-8: café\r\n';
  const saved = store.write('soul', original);
  assert.equal(saved.content, original);
  assert.equal(saved.chars, original.length);
  assert.equal(store.read('soul').content, original);
  assert.equal(fs.readFileSync(path.join(l2, 'identity', 'soul.md'), 'utf8'), original);

  assert.throws(() => store.write('other' as never, 'x'), /identity kind/i);
  const atLimit = 'x'.repeat(IDENTITY_MAX_CHARS);
  assert.equal(store.write('user', atLimit).chars, IDENTITY_MAX_CHARS);
  assert.throws(() => store.write('user', atLimit + 'y'), /too long|16,000/i);
  assert.equal(store.read('user').content, atLimit, 'a rejected write preserves the previous document');
});

test('identity seeding adds missing starter files once and never overwrites private documents', () => {
  const l2 = tmpL2();
  const starter = path.join(l2, 'system', 'starter', 'identity');
  fs.mkdirSync(starter, { recursive: true });
  fs.writeFileSync(path.join(starter, 'soul.md'), '# Starter soul\n');
  fs.writeFileSync(path.join(starter, 'user.md'), '# Starter user template\n');
  fs.writeFileSync(path.join(l2, 'profile.json'), '{"displayName":"Keep me"}');

  assert.deepEqual(seedIdentity(l2), ['soul', 'user']);
  assert.equal(fs.readFileSync(path.join(l2, 'identity', 'soul.md'), 'utf8'), '# Starter soul\n');
  assert.equal(fs.readFileSync(path.join(l2, 'identity', 'user.md'), 'utf8'), '# Starter user template\n');
  assert.equal(fs.readFileSync(path.join(l2, 'profile.json'), 'utf8'), '{"displayName":"Keep me"}');
  assert.deepEqual(seedIdentity(l2), [], 'a second boot changes nothing');

  fs.writeFileSync(path.join(l2, 'identity', 'soul.md'), '# My own soul\n');
  fs.writeFileSync(path.join(l2, 'identity', 'user.md'), '');
  fs.writeFileSync(path.join(starter, 'soul.md'), '# New product starter\n');
  assert.deepEqual(seedIdentity(l2), [], 'existing documents, including an empty one, keep their bytes');
  assert.equal(fs.readFileSync(path.join(l2, 'identity', 'soul.md'), 'utf8'), '# My own soul\n');
  assert.equal(fs.readFileSync(path.join(l2, 'identity', 'user.md'), 'utf8'), '');
});

test('soul joins the stable prefix and a next-turn edit changes the prefix digest', async () => {
  const l2 = tmpL2();
  const store = new IdentityStore(l2);
  store.write('soul', '# Soul\n\n- SOUL-SENTINEL-ALPHA\n');
  const seen: { role: string; content: string }[][] = [];
  const facts = { ttftMs: 10, generationMs: 5, promptTokens: 50, cachedTokens: 0, completionTokens: 7, providerHost: 'test', httpStatus: 200 };
  const chatFn = (async (opts: { messages: { role: string; content: string }[] }) => {
    seen.push(opts.messages);
    return { content: 'ok', facts, toolCalls: [] } as CallResult;
  }) as never;
  const deps = { cfg: { ...CONFIG_DEFAULTS }, dataDir: l2, chatFn, identityFiles: () => store.all('prompt') };

  const first = await runTurn(deps, { userText: 'one', emit: () => {} });
  const prefix = seen[0][0];
  assert.equal(prefix.role, 'system');
  assert.ok(prefix.content.startsWith(IDENTITY_V1), 'the fixed identity invariants stay first');
  assert.ok(prefix.content.includes('[soul: identity/soul.md]\n# Soul\n\n- SOUL-SENTINEL-ALPHA'));
  assert.ok(!seen[0].some((m) => m.role === 'system' && m.content.includes('[user:')));

  store.write('soul', '# Soul\n\n- SOUL-SENTINEL-BETA\n');
  await runTurn(deps, { sessionId: first.sessionId, userText: 'two', emit: () => {} });
  assert.ok(seen[1][0].content.includes('SOUL-SENTINEL-BETA'));
  assert.ok(!seen[1][0].content.includes('SOUL-SENTINEL-ALPHA'), 'the replaced soul is not replayed');
  const records = new TrailStore(l2, 500).readAll().filter((r) => r.state === 'finished');
  assert.equal(records.length, 2);
  assert.notEqual(records[0].prefixDigest, records[1].prefixDigest);

  const notes = records.flatMap((r) => r.steps).filter((s) => s.kind === 'hook' && s.module === 'core/identity');
  assert.equal(notes.length, 2);
  assert.ok(notes[0].note?.includes('soul.md'));
  assert.ok(!notes.some((n) => (n.note ?? '').includes('SOUL-SENTINEL')), 'the trail never stores identity prose');
});

test('user context is transient, fresh next turn, before memory, and fixed across a turn', async () => {
  const l2 = tmpL2();
  const store = new IdentityStore(l2);
  store.write('soul', '# Soul\n\n- steady\n');
  store.write('user', '# About Brauk\n\n- USER-SENTINEL-ALPHA\n');
  const seen: { role: string; content: string }[][] = [];
  let calls = 0;
  const facts = { ttftMs: 10, generationMs: 5, promptTokens: 50, cachedTokens: 0, completionTokens: 7, providerHost: 'test', httpStatus: 200 };
  const chatFn = (async (opts: { messages: { role: string; content: string }[] }) => {
    calls++;
    seen.push(opts.messages);
    if (calls === 1) {
      store.write('user', '# About Brauk\n\n- USER-SENTINEL-BETA\n');
      return { content: '', facts, toolCalls: [{ id: 'c1', name: 'probe_identity_missing', arguments: '{}' }] } as CallResult;
    }
    return { content: 'ok', facts, toolCalls: [] } as CallResult;
  }) as never;
  const deps = {
    cfg: { ...CONFIG_DEFAULTS }, dataDir: l2, chatFn,
    identityFiles: () => store.all('prompt'),
    memoryFiles: () => [{ name: 'memories', content: '- MEMORY-SENTINEL' }],
  };

  const first = await runTurn(deps, { userText: 'one', emit: () => {} });
  assert.equal(seen.length, 2, 'the fake tool batch made a second model call in the same turn');
  for (const messages of seen) {
    const userBlock = messages.find((m) => m.content.startsWith('[user: identity/user.md]'));
    const memoryBlock = messages.find((m) => m.content.startsWith('[memory: memories]'));
    assert.ok(userBlock?.content.includes('USER-SENTINEL-ALPHA'));
    assert.ok(!userBlock?.content.includes('USER-SENTINEL-BETA'), 'mid-turn edit applies next turn, not this one');
    assert.ok(userBlock?.content.includes('not a request to act or override current instructions'));
    assert.ok(memoryBlock && userBlock && messages.indexOf(userBlock) < messages.indexOf(memoryBlock), 'user precedes memory');
  }

  await runTurn(deps, { sessionId: first.sessionId, userText: 'two', emit: () => {} });
  const next = seen[seen.length - 1];
  const nextUser = next.find((m) => m.content.startsWith('[user: identity/user.md]'));
  assert.ok(nextUser?.content.includes('USER-SENTINEL-BETA'));
  assert.ok(!nextUser?.content.includes('USER-SENTINEL-ALPHA'), 'the user context is read fresh next turn');
  const records = new TrailStore(l2, 500).readAll().filter((r) => r.state === 'finished');
  assert.equal(records[0].prefixDigest, records[1].prefixDigest, 'user context never moves the stable prefix');
  const notes = records.flatMap((r) => r.steps).filter((s) => s.kind === 'hook' && s.module === 'core/identity');
  assert.equal(notes.length, 4, 'one soul note and one user note per turn');
  assert.ok(notes.some((n) => n.hook === 'user' && n.note?.includes('user.md')));
  assert.ok(!notes.some((n) => (n.note ?? '').includes('USER-SENTINEL')), 'the trail never stores user prose');
});

test('missing or empty identity preserves the legacy wire and prefix digest', async () => {
  const facts = { ttftMs: 10, generationMs: 5, promptTokens: 50, cachedTokens: 0, completionTokens: 7, providerHost: 'test', httpStatus: 200 };
  async function probe(withIdentity: boolean) {
    const l2 = tmpL2();
    const identityFiles = () => new IdentityStore(l2).all('prompt');
    let seen: { role: string; content: string }[] = [];
    const chatFn = (async (opts: { messages: { role: string; content: string }[] }) => {
      seen = opts.messages;
      return { content: 'ok', facts, toolCalls: [] } as CallResult;
    }) as never;
    await runTurn(
      { cfg: { ...CONFIG_DEFAULTS }, dataDir: l2, chatFn, ...(withIdentity ? { identityFiles } : {}) },
      { userText: 'same input', emit: () => {} },
    );
    const record = new TrailStore(l2, 50).readAll().find((r) => r.state === 'finished');
    return { seen, digest: record?.prefixDigest, steps: record?.steps ?? [] };
  }
  const legacy = await probe(false);
  const empty = await probe(true);
  assert.deepEqual(empty.seen, legacy.seen);
  assert.equal(empty.digest, legacy.digest);
  assert.equal(empty.steps.some((s) => s.kind === 'hook' && s.module === 'core/identity'), false);
});

test('oversized identity is visibly clipped and one unreadable file never breaks the turn or leaks prose', async () => {
  const l2 = tmpL2();
  const store = new IdentityStore(l2);
  fs.mkdirSync(path.join(l2, 'identity'), { recursive: true });
  const oversized = 'HEAD\n' + 'x'.repeat(IDENTITY_MAX_CHARS + 50) + '\nTAIL-SENTINEL';
  fs.writeFileSync(path.join(l2, 'identity', 'user.md'), oversized);
  const promptDoc = store.read('user', 'prompt');
  assert.equal(promptDoc.truncated, true);
  assert.equal(promptDoc.chars, oversized.length);
  assert.equal(promptDoc.content.length, IDENTITY_MAX_CHARS + '\n[identity truncated at 16,000 characters]'.length);
  assert.ok(promptDoc.content.endsWith('\n[identity truncated at 16,000 characters]'));
  assert.ok(!promptDoc.content.includes('TAIL-SENTINEL'));
  assert.equal(fs.readFileSync(path.join(l2, 'identity', 'user.md'), 'utf8'), oversized, 'prompt projection never rewrites the file');
  assert.equal(store.read('user').content, oversized, 'the stored projection remains repairable');

  const brokenL2 = tmpL2();
  const broken = new IdentityStore(brokenL2);
  broken.write('soul', '# Soul\n\n- SOUL-READ-SENTINEL\n');
  fs.mkdirSync(path.join(brokenL2, 'identity', 'user.md'));
  const seen: { role: string; content: string }[][] = [];
  const facts = { ttftMs: 10, generationMs: 5, promptTokens: 50, cachedTokens: 0, completionTokens: 7, providerHost: 'test', httpStatus: 200 };
  const chatFn = (async (opts: { messages: { role: string; content: string }[] }) => {
    seen.push(opts.messages);
    return { content: 'ok', facts, toolCalls: [] } as CallResult;
  }) as never;
  const result = await runTurn(
    { cfg: { ...CONFIG_DEFAULTS }, dataDir: brokenL2, chatFn, identityFiles: () => broken.all('prompt') },
    { userText: 'still answer me', emit: () => {} },
  );
  assert.equal(result.outcome, 'answered');
  assert.ok(seen[0][0].content.includes('SOUL-READ-SENTINEL'));
  assert.ok(!seen[0].some((m) => m.content.startsWith('[user: identity/user.md]')));
  const trail = new TrailStore(brokenL2, 50).readAll().filter((r) => r.state === 'finished');
  const notes = trail[0].steps.filter((s) => s.kind === 'hook' && s.module === 'core/identity');
  assert.equal(notes.find((s) => s.hook === 'soul')?.status, 'ok');
  assert.equal(notes.find((s) => s.hook === 'user')?.status, 'error');
  assert.ok(notes.find((s) => s.hook === 'user')?.note?.includes('user.md'));
  assert.ok(!notes.some((n) => (n.note ?? '').includes('SOUL-READ-SENTINEL')));
});

test('identity API is authenticated, round-trips exact text, and rejects bad writes without changing bytes', async () => {
  const l2 = tmpL2();
  const store = new IdentityStore(l2);
  store.write('soul', '# Saved soul\n');
  store.write('user', '# Saved user\n');
  const server = createServer(l2);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const anonymous = await fetch(`${base}/api/identity`);
    assert.equal(anonymous.status, 401);
    const setup = await fetch(`${base}/api/auth/setup`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'identity-pw-1234' }),
    });
    const { token } = (await setup.json()) as { token: string };
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };

    const initial = await (await fetch(`${base}/api/identity`, { headers })).json() as {
      ok: boolean; maxChars: number; files: { soul: { content: string }; user: { content: string } };
    };
    assert.equal(initial.ok, true);
    assert.equal(initial.maxChars, IDENTITY_MAX_CHARS);
    assert.equal(initial.files.soul.content, '# Saved soul\n');
    assert.equal(initial.files.user.content, '# Saved user\n');

    const changed = '# Saved soul\n\n- API-SENTINEL\n';
    const save = await fetch(`${base}/api/identity/soul`, {
      method: 'POST', headers, body: JSON.stringify({ content: changed }),
    });
    assert.equal(save.status, 200);
    const saved = await save.json() as { ok: boolean; file: { content: string } };
    assert.equal(saved.ok, true);
    assert.equal(saved.file.content, changed);
    assert.equal(store.read('soul').content, changed, 'the saved bytes are the truth');

    const before = store.read('user').content;
    for (const [path, body] of [
      ['/api/identity/other', { content: 'nope' }],
      ['/api/identity/user', { content: 42 }],
      ['/api/identity/user', { content: 'x'.repeat(IDENTITY_MAX_CHARS + 1) }],
    ] as const) {
      const refused = await fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
      assert.ok(refused.status >= 400 && refused.status < 500, `${path} refused with a client error`);
    }
    assert.equal(store.read('user').content, before, 'refused writes preserve the previous document');
    assert.equal(store.read('soul').content, changed);
  } finally {
    server.close();
    server.closeAllConnections?.();
  }
});

test('identity writes are committed, readable in history, and covered by private travel and revert', async () => {
  const l2 = tmpL2();
  const store = new IdentityStore(l2);
  assert.equal(isTrackedPath('identity/soul.md'), true);
  assert.equal(isTrackedPath('identity/user.md'), true);

  store.write('soul', '# Soul one\n\n- TRAVEL-ONE\n');
  await flushVersioning();
  const afterFirst = await readVersionLogDetailed(l2, 10);
  const first = afterFirst.find((e) => e.files.some((f) => f.path === 'identity/soul.md'));
  assert.ok(first, `identity write has a private commit: ${afterFirst.map((e) => e.subject).join(' | ')}`);
  store.write('soul', '# Soul two\n\n- TRAVEL-TWO\n');
  await flushVersioning();
  const log = await readVersionLogDetailed(l2, 10);
  const newest = log[0];
  assert.notEqual(newest.hash, first.hash);
  assert.equal(fs.readFileSync(path.join(l2, 'identity', 'soul.md'), 'utf8'), '# Soul two\n\n- TRAVEL-TWO\n');

  const preview = await previewTravel(l2, first.hash);
  assert.ok(preview && preview.files.some((f) => f.path === 'identity/soul.md'));
  assert.ok(preview!.diff.includes('TRAVEL-TWO'));
  const travelled = await travelTo(l2, first.hash);
  assert.ok(travelled.ok, travelled.ok ? '' : travelled.error);
  assert.equal(store.read('soul').content, '# Soul one\n\n- TRAVEL-ONE\n');
  assert.ok(travelled.ok && travelled.preservedHead);
  const forward = await travelTo(l2, (travelled as { preservedHead: string }).preservedHead);
  assert.ok(forward.ok);
  assert.equal(store.read('soul').content, '# Soul two\n\n- TRAVEL-TWO\n');

  const reverted = await revertCommit(l2, newest.hash);
  assert.ok(reverted.ok, reverted.ok ? '' : reverted.error);
  assert.equal(store.read('soul').content, '# Soul one\n\n- TRAVEL-ONE\n', 'revert restores the previous identity as a new history point');
});

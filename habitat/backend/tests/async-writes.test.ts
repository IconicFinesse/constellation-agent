// Async session writes (0.97.0, item 11) — fs.promises + tmp/rename,
// serialized per file through a promise chain; the engine awaits them so
// the durability contract (saved before the call) is unchanged.
import { test } from 'node:test';
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { saveSession, saveSessionAsync, savePromptSnapshotAsync, loadPromptSnapshot, loadSession, Session } from '../src/sessions';
import { runTurn } from '../src/engine';
import { CONFIG_DEFAULTS } from '../src/config';
import { CallResult } from '../src/provider';

const facts = { ttftMs: 10, generationMs: 20, promptTokens: 100, cachedTokens: 50, completionTokens: 10, providerHost: 'test', httpStatus: 200, finishReason: 'stop', attempts: 1 };

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-async-'));
}

const bigHistory = (n: number, size: number): Session['history'] =>
  Array.from({ length: n }, (_, i) => ({ role: i % 2 ? ('assistant' as const) : ('user' as const), content: `m${i} ` + 'x'.repeat(size) }));

test('two saves without awaiting serialize: the final file is always the second payload', async () => {
  const dir = tmpDir();
  for (let round = 0; round < 25; round++) {
    const a: Session = { id: `s-order-${round}`, createdTs: 1, history: bigHistory(40, 15_000) }; // ~600 KB
    const b: Session = { id: a.id, createdTs: 1, history: [{ role: 'user', content: 'second' }] };
    const p1 = saveSessionAsync(dir, a);
    const p2 = saveSessionAsync(dir, b);
    // b mutates after the call — the payload was serialized at call time
    b.history.push({ role: 'assistant', content: 'late mutation' });
    await Promise.all([p1, p2]);
    const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'sessions', `${a.id}.json`), 'utf8')) as Session;
    assert.equal(onDisk.history.length, 1, `round ${round}: the second save is the final state`);
    assert.equal(onDisk.history[0].content, 'second', `round ${round}: no late mutation leaked`);
  }
});

test('saves for different sessions run independently and both land', async () => {
  const dir = tmpDir();
  const list = Array.from({ length: 6 }, (_, i) => ({ id: `s-par-${i}`, createdTs: 1, history: bigHistory(5, 2_000) }));
  await Promise.all(list.map((s) => saveSessionAsync(dir, s)));
  for (const s of list) {
    const got = loadSession(dir, s.id);
    assert.equal(got.history.length, 5);
  }
});

test('async save leaves the same bytes as the sync save (tmp + rename, atomic)', async () => {
  const dirSync = tmpDir();
  const dirAsync = tmpDir();
  const s: Session = { id: 's-same', createdTs: 7, history: [{ role: 'user', content: 'hello' }], compactions: [{ digest: 'd', coversUntil: 1, createdAt: 9 }] };
  saveSession(dirSync, s);
  const syncBytes = fs.readFileSync(path.join(dirSync, 'sessions', 's-same.json'), 'utf8');
  await saveSessionAsync(dirAsync, s);
  const asyncBytes = fs.readFileSync(path.join(dirAsync, 'sessions', 's-same.json'), 'utf8');
  assert.equal(asyncBytes, syncBytes, 'same serialization, byte for byte');
  assert.ok(!fs.existsSync(path.join(dirAsync, 'sessions', 's-same.json.tmp')), 'no tmp left behind');
});

test('prompt snapshots serialize the same way', async () => {
  const dir = tmpDir();
  const first = { ts: 1, turnId: 't1', model: 'm', prefixDigest: 'p', totalTokens: 10, sections: [{ name: 'big', chars: 9, tokens: 2, text: 'x'.repeat(500_000) }] };
  const second = { ...first, ts: 2, turnId: 't2', sections: [{ name: 'small', chars: 5, tokens: 1, text: 'tiny' }] };
  const p1 = savePromptSnapshotAsync(dir, 's-prompt', first);
  const p2 = savePromptSnapshotAsync(dir, 's-prompt', second);
  await Promise.all([p1, p2]);
  const got = loadPromptSnapshot(dir, 's-prompt')!;
  assert.equal(got.turnId, 't2', 'the second snapshot wins');
  assert.equal(got.sections[0].text, 'tiny');
});

test('durability contract: the user message is on disk before the model call begins', async () => {
  const dir = tmpDir();
  const observed: { text: string | null } = { text: null };
  const chatFn = (async () => {
    const files = fs.readdirSync(path.join(dir, 'sessions')).filter((f) => f.endsWith('.json'));
    const found = files.map((f) => fs.readFileSync(path.join(dir, 'sessions', f), 'utf8')).find((t) => t.includes('secret-user-message'));
    observed.text = found ?? null;
    return { content: 'ok', facts, toolCalls: [] } as CallResult;
  }) as never;
  const out = await runTurn({ cfg: { ...CONFIG_DEFAULTS }, dataDir: dir, chatFn }, { userText: 'secret-user-message', emit: () => {} });
  assert.ok(observed.text && observed.text.includes('secret-user-message'), 'the engine awaited the save before calling the model');
  assert.equal(out.outcome, 'answered');
});

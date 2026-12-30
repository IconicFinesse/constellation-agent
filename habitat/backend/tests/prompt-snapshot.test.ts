// Fidelity Step 12 — prompt inspection: a turn leaves a snapshot of
// the prompt exactly as first assembled (prefix, transient sections,
// history), readable per session, and snapshots never leak into the
// session list.
import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runTurn } from '../src/engine';
import { loadPromptSnapshot, listSessions } from '../src/sessions';
import { IdentityStore } from '../src/identity';
import { CONFIG_DEFAULTS } from '../src/config';
import { CallResult } from '../src/provider';

function tmpDirs(): { l1: string; l2: string } {
  return {
    l1: fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-l1-')),
    l2: fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-l2-')),
  };
}
const facts = { ttftMs: 10, generationMs: 5, promptTokens: 50, cachedTokens: 0, completionTokens: 7, providerHost: 'test', httpStatus: 200 };
function fakeChat(reply: string) {
  return (async (opts: { onDelta?: (t: string) => void }) => {
    opts.onDelta?.(reply);
    return { content: reply, facts, toolCalls: [] } as CallResult;
  }) as never;
}

test('prompt snapshot: sections, totals, and list hygiene', async () => {
  const { l1, l2 } = tmpDirs();
  fs.mkdirSync(path.join(l2, 'memory'), { recursive: true });
  fs.writeFileSync(path.join(l2, 'memory', 'notes.transient.include.md'), '# Notes\n\n- Alpha fact one.\n');
  const memoryFiles = () => [{ name: 'notes', content: fs.readFileSync(path.join(l2, 'memory', 'notes.transient.include.md'), 'utf8') }];
  const identity = new IdentityStore(l2);
  identity.write('soul', '# Soul\n\n- SNAPSHOT-SOUL\n');
  identity.write('user', '# About Brauk\n\n- SNAPSHOT-USER\n');
  const identityFiles = () => identity.all('prompt');
  const result = await runTurn(
    { cfg: { ...CONFIG_DEFAULTS }, dataDir: l2, chatFn: fakeChat('Understood.'), memoryFiles, identityFiles },
    { userText: 'What do you know?', emit: () => {} },
  );
  const snap = loadPromptSnapshot(l2, result.sessionId);
  assert.ok(snap, 'snapshot exists after a turn');
  assert.equal(snap.model, CONFIG_DEFAULTS.model);
  assert.ok(snap.prefixDigest);
  const names = snap.sections.map((s) => s.name);
  assert.equal(names[0], 'Stable prefix (system)');
  assert.ok(snap.sections[0].text.includes('[soul: identity/soul.md]') && snap.sections[0].text.includes('SNAPSHOT-SOUL'));
  assert.ok(names.some((n) => n.startsWith('user:')), `user section present: ${names.join(' | ')}`);
  assert.ok(names.some((n) => n.startsWith('memory:')), `memory section present: ${names.join(' | ')}`);
  assert.ok(names.some((n) => n.startsWith('Conversation history')), 'history section present');
  const user = snap.sections.find((s) => s.name.startsWith('user:'));
  assert.ok(user && user.text.includes('SNAPSHOT-USER'), 'user section carries the actual text');
  assert.ok(names.indexOf(user.name) < names.findIndex((n) => n.startsWith('memory:')), 'user is inspected before memory');
  const memory = snap.sections.find((s) => s.name.startsWith('memory:'));
  assert.ok(memory && memory.text.includes('Alpha fact one.'), 'section carries the actual text');
  assert.equal(snap.totalTokens, snap.sections.reduce((n, s) => n + s.tokens, 0), 'total is the section sum');
  for (const s of snap.sections) assert.ok(s.tokens > 0 && s.chars > 0, `section ${s.name} has counts`);
  assert.deepEqual(listSessions(l2), [result.sessionId], 'snapshot file does not leak into the session list');
  // A second turn overwrites with the newer assembly.
  const second = await runTurn(
    { cfg: { ...CONFIG_DEFAULTS }, dataDir: l2, chatFn: fakeChat('More.'), memoryFiles, identityFiles },
    { sessionId: result.sessionId, userText: 'And now?', emit: () => {} },
  );
  const snap2 = loadPromptSnapshot(l2, result.sessionId);
  assert.equal(snap2?.turnId, second.turnId);
  const history2 = snap2?.sections.find((s) => s.name.startsWith('Conversation history'));
  assert.ok(history2 && history2.text.includes('Understood.'), 'second snapshot history includes the first reply');
});

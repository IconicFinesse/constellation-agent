// Phase 4 Step 1 — the memory core: line-accurate parsing in v1's
// include format, entry-level writes that leave every untouched line
// byte-for-byte intact, and the versioning extension to memory/ +
// skills/. The fixture mirrors Brauk's real memory file's shape
// (plain codename lines, blank separators, long bullet entries, no
// trailing newline).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { MemoryStore, parseMemoryEntries } from '../src/memory';
import { isTrackedPath } from '../src/versioning';
import { runTurn, type TurnDeps } from '../src/engine';
import { CONFIG_DEFAULTS } from '../src/config';
import { TrailStore } from '../src/trail';
import type { CallResult } from '../src/provider';

const FIXTURE = [
  'The engine acceptance codename is FIREFLY-7.',
  'The v1.6 proving run codename is KESTREL-2.',
  '',
  '- 2026-12-16: a long dated entry about the C4 fix, with commas, semicolons; and a duration of 290,406 ms inside it.',
  '',
  '## Preferences',
  '- Dr Pepper, not coffee.',
  'Plain line under a heading.',
].join('\n');

function tmpL2(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-mem-'));
  fs.mkdirSync(path.join(dir, 'memory'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'memory', 'memories.transient.include.md'), FIXTURE);
  return dir;
}

test('memory: parse follows the Atlas semantics (sections, ordinals, line addresses)', () => {
  const entries = parseMemoryEntries(FIXTURE);
  assert.equal(entries.length, 5);
  assert.equal(entries[0].line, 0);
  assert.equal(entries[0].section, '');
  assert.equal(entries[2].line, 3);
  assert.equal(entries[2].text.startsWith('2026-12-16:'), true);
  assert.equal(entries[3].section, 'Preferences');
  assert.equal(entries[3].line, 6);
  assert.equal(entries[4].line, 7);
  assert.equal(entries[4].ordinal, 4);
});

test('memory: edit replaces only the entry text and preserves the bullet', () => {
  const l2 = tmpL2();
  const store = new MemoryStore(l2);
  const before = fs.readFileSync(path.join(l2, 'memory', 'memories.transient.include.md'), 'utf8');
  const edited = store.editEntry('memories.transient.include.md', 6, 'Dr Pepper, always.');
  assert.equal(edited.text, 'Dr Pepper, always.');
  const after = fs.readFileSync(path.join(l2, 'memory', 'memories.transient.include.md'), 'utf8');
  const beforeLines = before.split('\n');
  const afterLines = after.split('\n');
  assert.equal(afterLines.length, beforeLines.length);
  afterLines.forEach((line, i) => {
    if (i === 6) assert.equal(line, '- Dr Pepper, always.');
    else assert.equal(line, beforeLines[i], `line ${i} must be untouched`);
  });
  // A plain line edits without gaining a bullet.
  store.editEntry('memories.transient.include.md', 0, 'The engine acceptance codename is FIREFLY-8.');
  const finalLines = fs.readFileSync(path.join(l2, 'memory', 'memories.transient.include.md'), 'utf8').split('\n');
  assert.equal(finalLines[0], 'The engine acceptance codename is FIREFLY-8.');
});

test('memory: add appends at the end or inside a named section; delete removes one line', () => {
  const l2 = tmpL2();
  const store = new MemoryStore(l2);
  const appended = store.addEntry('memories.transient.include.md', 'A brand new memory.');
  const lines = fs.readFileSync(path.join(l2, 'memory', 'memories.transient.include.md'), 'utf8').split('\n');
  assert.equal(lines[lines.length - 1], 'A brand new memory.');
  assert.equal(appended.line, lines.length - 1);

  const inSection = store.addEntry('memories.transient.include.md', '- Tea is fine too.', 'Preferences');
  assert.equal(inSection.section, 'Preferences');
  const lines2 = fs.readFileSync(path.join(l2, 'memory', 'memories.transient.include.md'), 'utf8').split('\n');
  // The section runs to EOF (no later heading), so its last entry is
  // the line appended above — the insert lands right after it.
  assert.equal(lines2[inSection.line], '- Tea is fine too.');
  assert.equal(lines2[inSection.line - 1], 'A brand new memory.');

  store.deleteEntry('memories.transient.include.md', inSection.line);
  const lines3 = fs.readFileSync(path.join(l2, 'memory', 'memories.transient.include.md'), 'utf8').split('\n');
  assert.equal(lines3.includes('- Tea is fine too.'), false);
  assert.equal(lines3.length, lines2.length - 1);
});

test('memory: invalid addresses and names are refused, not written', () => {
  const l2 = tmpL2();
  const store = new MemoryStore(l2);
  assert.throws(() => store.editEntry('memories.transient.include.md', 2, 'blank line edit'));
  assert.throws(() => store.deleteEntry('memories.transient.include.md', 5)); // heading line
  assert.throws(() => store.addEntry('../escape.include.md', 'nope'));
  assert.throws(() => store.addEntry('notes.txt', 'wrong extension'));
  assert.throws(() => store.addEntry('memories.transient.include.md', 'two\nlines'));
  assert.throws(() => store.addEntry('memories.transient.include.md', 'x', 'No Such Section'));
});

test('memory in the prompt: fresh every turn, trail-noted, prefix digest unmoved', async () => {
  const l2 = tmpL2();
  const store = new MemoryStore(l2);
  const seen: { role: string; content: string }[][] = [];
  const facts = { ttftMs: 10, generationMs: 5, promptTokens: 50, cachedTokens: 0, completionTokens: 7, providerHost: 'test', httpStatus: 200 };
  const chatFn = (async (opts: { messages: { role: string; content: string }[] }) => {
    seen.push(opts.messages);
    return { content: 'a reply', facts, toolCalls: [] } as CallResult;
  }) as never;
  const deps: TurnDeps = {
    cfg: { ...CONFIG_DEFAULTS }, l1Dir: l2, l2Dir: l2, chatFn,
    memoryFiles: () => store.allContent(),
  };
  const first = await runTurn(deps, { userText: 'one', emit: () => {} });
  assert.ok(seen[0].some((m) => m.content.includes('[memory: memories.transient.include.md]') && m.content.includes('FIREFLY-7')));

  // The correction: edit an entry between turns.
  store.editEntry('memories.transient.include.md', 0, 'The engine acceptance codename is FIREFLY-8.');
  const second = await runTurn(deps, { sessionId: first.sessionId, userText: 'two', emit: () => {} });
  assert.ok(seen[1].some((m) => m.content.includes('FIREFLY-8')), 'the next turn reflects the correction');
  assert.ok(!seen[1].some((m) => m.content.includes('FIREFLY-7')), 'the corrected text is gone');

  const records = new TrailStore(l2, 500).readAll().filter((r) => r.state === 'finished');
  assert.equal(records.length, 2);
  assert.equal(records[0].prefixDigest, records[1].prefixDigest, 'memory never touches the stable prefix');
  const notes = records.flatMap((r) => r.steps).filter((s) => s.kind === 'hook' && s.module === 'core/memory');
  assert.equal(notes.length, 2);
  assert.ok(notes[0].note?.includes('5 entries'));
});

test('versioning: memory/ and skills/ are tracked trees now', () => {
  assert.equal(isTrackedPath('memory/memories.transient.include.md'), true);
  assert.equal(isTrackedPath('skills/first/SKILL.md'), true);
  assert.equal(isTrackedPath('modules/brauk/x/module.yaml'), true);
  assert.equal(isTrackedPath('sessions/abc.json'), false);
  assert.equal(isTrackedPath('engine-log/turns.jsonl'), false);
});

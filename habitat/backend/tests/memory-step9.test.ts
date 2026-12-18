// Fidelity Step 9 — the Atlas's topic-file creator, at the store level.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { MemoryStore } from '../src/memory';

function tmp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-mem9-'));
}

test('memory: createFile makes a loadable topic file and refuses duplicates', () => {
  const l2 = tmp();
  const store = new MemoryStore(l2);
  const name = store.createFile('Garden Notes');
  assert.equal(name, 'garden-notes.transient.include.md');
  const listed = store.list();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].name, name);
  // The new file takes entries under its heading right away.
  const entry = store.addEntry(name, 'Tomatoes go in after the last frost.', 'Garden Notes');
  assert.equal(entry.section, 'Garden Notes');
  assert.throws(() => store.createFile('garden-notes'), /already exists/);
  assert.throws(() => store.createFile('../escape'), /topic name/);
  assert.throws(() => store.createFile(''), /topic name/);
  assert.throws(() => store.createFile('bad!!name'), /topic name/);
});

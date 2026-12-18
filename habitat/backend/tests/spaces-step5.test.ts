import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SpacesStore } from '../src/spaces';

// Fidelity Step 5 backend surface: minimized state in the layout
// record, and icon/color metadata writes from the space header.

function tmpL2(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-spaces5-'));
}

test('spaces: minimized layout state round-trips; setMeta validates color', () => {
  const l2 = tmpL2();
  const store = new SpacesStore(l2);
  store.create('lab', 'The Lab');
  store.upsertWidget('lab', 'notes', 'yaml', 'title: "Notes"\n');

  const laid = store.setLayout('lab', { notes: { position: '0,0', size: '6x3', minimized: true } });
  assert.equal(laid?.layout.notes.minimized, true);
  const raw = fs.readFileSync(path.join(l2, 'spaces', 'lab', 'space.yaml'), 'utf8');
  assert.match(raw, /minimized: true/);
  const reread = store.read('lab');
  assert.equal(reread?.layout.notes.minimized, true);

  const unmin = store.setLayout('lab', { notes: { position: '0,0', size: '6x3' } });
  assert.equal(unmin?.layout.notes.minimized, undefined);

  const meta = store.setMeta('lab', { icon: 'science', color: '#59f0a8' });
  assert.equal(meta?.icon, 'science');
  assert.equal(meta?.color, '#59f0a8');
  const bad = store.setMeta('lab', { color: 'not-a-color' });
  assert.equal(bad?.color, '#59f0a8', 'invalid colors never land');
});

// Phase 4 Step 7 — Starforge core: bench registry + briefs, the 1:1
// binding rule, delete-bench-never-touches-the-module, and priming
// assembly (charter fallback, brief, bound-module key files, budget).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { BenchesStore } from '../src/starforge';
import { isTrackedPath } from '../src/versioning';

function tmpL2(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-forge-'));
}

test('benches: create/list/brief round-trip; ids slugify and dedupe', () => {
  const l2 = tmpL2();
  const store = new BenchesStore(l2);
  const a = store.create('My Cool Module!');
  assert.equal(a.id, 'my-cool-module');
  const b = store.create('My Cool Module!');
  assert.equal(b.id, 'my-cool-module-2');
  assert.equal(store.list().length, 2);
  assert.ok(store.brief(a.id).includes('My Cool Module!'));
  store.setBrief(a.id, '# Decisions\n\nLocked: TypeScript.');
  assert.ok(store.brief(a.id).includes('Locked: TypeScript.'));
  assert.throws(() => store.create('   '), /needs a title/);
});

test('benches: binding is 1:1 both ways; delete removes bench data only', () => {
  const l2 = tmpL2();
  const store = new BenchesStore(l2);
  const a = store.create('Bench A');
  const b = store.create('Bench B');
  // A bound module living in the layer — the delete must not touch it.
  const modDir = path.join(l2, 'modules', 'brauk', 'thing');
  fs.mkdirSync(modDir, { recursive: true });
  fs.writeFileSync(path.join(modDir, 'module.yaml'), 'title: Thing\n');
  store.bind(a.id, 'brauk/thing');
  assert.throws(() => store.bind(b.id, 'brauk/thing'), /already bound/);
  store.bind(a.id, null);
  store.bind(b.id, 'brauk/thing');
  assert.equal(store.get(b.id)?.moduleId, 'brauk/thing');
  assert.equal(store.remove(b.id), true);
  assert.equal(store.get(b.id), null);
  assert.ok(fs.existsSync(path.join(modDir, 'module.yaml')), 'the bound module survives bench deletion');
  assert.equal(store.remove(b.id), false);
});

test('benches: priming assembles charter (built-in fallback), brief, and bound files under budget', () => {
  const l2 = tmpL2();
  const store = new BenchesStore(l2);
  const a = store.create('Primed Bench');
  store.setBrief(a.id, 'BRIEF MARKER: the plan is three steps.');
  const modDir = path.join(l2, 'modules', 'brauk', 'thing');
  fs.mkdirSync(modDir, { recursive: true });
  fs.writeFileSync(path.join(modDir, 'module.yaml'), 'title: Thing\n');
  fs.writeFileSync(path.join(modDir, 'AGENTS.md'), 'MODULE NOTES MARKER');
  store.bind(a.id, 'brauk/thing');
  const priming = store.priming(a.id);
  assert.ok(priming);
  assert.ok(priming.text.includes('[bench: Primed Bench]'));
  assert.ok(priming.text.includes('BRIEF MARKER'));
  assert.ok(priming.text.includes('MODULE NOTES MARKER'));
  assert.ok(priming.note.includes('built-in'));
  assert.ok(priming.note.includes('bound brauk/thing'));
  // The module's own charter.md, when placed, wins over the built-in.
  const forgeDir = path.join(l2, 'modules', 'brauk', 'starforge');
  fs.mkdirSync(forgeDir, { recursive: true });
  fs.writeFileSync(path.join(forgeDir, 'charter.md'), 'CUSTOM CHARTER MARKER');
  const priming2 = store.priming(a.id);
  assert.ok(priming2?.text.includes('CUSTOM CHARTER MARKER'));
  assert.ok(priming2?.note.includes('module charter.md'));
  assert.equal(store.priming('no-such-bench'), null);
});

test('benches: starforge/ is a versioned tree', () => {
  assert.equal(isTrackedPath('starforge/benches.json'), true);
  assert.equal(isTrackedPath('starforge/benches/x/brief.md'), true);
});

test('benches: identity + lifecycle (Fidelity Step 11) — defaults, validation, update, activity', () => {
  const l2 = tmpL2();
  const store = new BenchesStore(l2);
  const plain = store.create('Plain Bench');
  assert.equal(plain.icon, '🔨');
  assert.equal(plain.color, '#ffb24d');
  assert.equal(plain.archived, false);
  assert.equal(plain.lastActiveAt, plain.createdAt);
  const styled = store.create('Styled Bench', '🚀', '#59f0a8');
  assert.equal(styled.icon, '🚀');
  assert.equal(styled.color, '#59f0a8');
  const fallback = store.create('Fallback Bench', '', 'not-a-color');
  assert.equal(fallback.icon, '🔨');
  assert.equal(fallback.color, '#ffb24d');
  // Update: rename, recolor, archive — and binding rides the same door.
  const updated = store.update(plain.id, { title: 'Renamed Bench', color: '#9ad8ff', archived: true });
  assert.equal(updated.title, 'Renamed Bench');
  assert.equal(updated.color, '#9ad8ff');
  assert.equal(updated.archived, true);
  assert.ok(updated.lastActiveAt >= plain.lastActiveAt);
  const bound = store.update(plain.id, { moduleId: 'brauk/thing' });
  assert.equal(bound.moduleId, 'brauk/thing');
  assert.throws(() => store.update(styled.id, { moduleId: 'brauk/thing' }), /already bound/);
  assert.throws(() => store.update(plain.id, { title: '  ' }), /needs a title/);
  // A pre-Step-11 record (no identity fields) reads back with defaults.
  const regFile = path.join(l2, 'starforge', 'benches.json');
  const reg = JSON.parse(fs.readFileSync(regFile, 'utf8')) as { benches: Record<string, unknown>[] };
  delete reg.benches[0].icon; delete reg.benches[0].color; delete reg.benches[0].archived; delete reg.benches[0].lastActiveAt;
  fs.writeFileSync(regFile, JSON.stringify(reg));
  const reread = store.get(plain.id);
  assert.equal(reread?.icon, '🔨');
  assert.equal(reread?.archived, false);
  assert.equal(reread?.lastActiveAt, reread?.createdAt);
});

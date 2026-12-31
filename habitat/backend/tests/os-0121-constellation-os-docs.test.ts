// Constellation OS documentation front door: the guide must be indexed,
// reachable from the product docs and authoring kit/seed, and complete
// enough to route a person or CA from "module" to "OS-integrated module".
import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'fs';
import * as path from 'path';

const HABITAT = path.resolve(__dirname, '..', '..', '..');
const read = (rel: string) => fs.readFileSync(path.join(HABITAT, rel), 'utf8');
const DOCS = 'modules/_core/documentation/docs';

test('Constellation OS guide is indexed, present, and covers the OS surfaces and contract', () => {
  const index = JSON.parse(read(`${DOCS}/index.json`)) as {
    path: string;
    title: string;
    group: string;
    description: string;
  }[];
  const entry = index.find((item) => item.path === 'docs/constellation-os.md');
  assert.ok(entry, 'constellation-os.md must be in the documentation index');
  assert.equal(entry.title, 'Constellation OS');
  assert.equal(entry.group, 'Building');
  assert.match(entry.description, /shell contract/i);
  assert.equal(index.length, 20);
  for (const item of index) {
    assert.ok(
      fs.existsSync(path.join(HABITAT, DOCS, path.basename(item.path))),
      `indexed document exists: ${item.path}`,
    );
  }
  const guide = read(`${DOCS}/constellation-os.md`);
  for (const surface of ['Menu Bar', 'Dock', 'Desktop', 'Spaces', 'Settings', 'Agent']) {
    assert.ok(guide.includes(surface), `guide names the ${surface} surface`);
  }
  for (const term of [
    'host.shell',
    '`shell`',
    'composite',
    '_core/topbar',
    '_core/dock',
    '_core/dashboard',
    '_core/spaces',
    '_core/settings',
    '_core/agent',
  ]) {
    assert.ok(guide.includes(term), `guide covers ${term}`);
  }
  assert.match(guide, /publishStatus/);
  assert.match(guide, /publishContext/);
  assert.match(guide, /never a private fork/i);
});

test('Constellation OS guide is linked from product docs, authoring kit, seed, and L1 root rail', () => {
  for (const rel of [
    `${DOCS}/overview.md`,
    `${DOCS}/authoring.md`,
    `${DOCS}/module-contract.md`,
    'authoring/development/SKILL.md',
    'authoring/development/window-half.md',
    'authoring/skills-seed/development/SKILL.md',
    'root/AGENTS.md',
  ]) {
    assert.match(read(rel), /constellation-os\.md/, `${rel} must link the OS guide`);
  }
});

test('documentation rail count matches the docs library', () => {
  const files = fs.readdirSync(path.join(HABITAT, DOCS)).filter((name) => name.endsWith('.md'));
  assert.equal(files.length, 20);
  assert.match(read('modules/_core/documentation/AGENTS.md'), /20 documents/);
});

test('Development seed routes CA to the authoring kit and OS shell fields', () => {
  const seed = read('authoring/skills-seed/development/SKILL.md');
  assert.match(seed, /L1\/authoring\/development\/SKILL\.md/);
  assert.match(seed, /L1\/modules\/_core\/documentation\/docs\/constellation-os\.md/);
  for (const field of [
    '`shell:`',
    '`settings[]`',
    '`commands[]`',
    '`menus[]`',
    '`status[]`',
    '`context[]`',
    '`widgets:`',
    '`host.shell`',
  ]) {
    assert.ok(seed.includes(field), `seed names ${field}`);
  }
});

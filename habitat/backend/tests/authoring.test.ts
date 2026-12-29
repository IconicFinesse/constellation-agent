// The editable authoring kit is product source; only the private skill
// catalog seeds additively from its skills-seed folder.
import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { kitRoot, seedSkills } from '../src/authoring';

test('kitRoot prefers L1 product authoring and falls back explicitly to factory', () => {
  const l2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-kit-'));
  const factory = path.join(l2, 'factory');
  fs.mkdirSync(path.join(factory, 'authoring', 'development'), { recursive: true });
  fs.writeFileSync(path.join(factory, 'authoring', 'development', 'SKILL.md'), 'factory kit\n');
  assert.equal(kitRoot(l2, factory), path.join(factory, 'authoring'));
  const product = path.join(l2, 'system', 'authoring', 'development');
  fs.mkdirSync(product, { recursive: true });
  fs.writeFileSync(path.join(product, 'SKILL.md'), 'product kit\n');
  assert.equal(kitRoot(l2, factory), path.join(l2, 'system', 'authoring'));
});

test('seedSkills is additive and never overwrites an edited private skill', () => {
  const l2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-skills-'));
  const kit = path.join(l2, 'kit');
  const seed = path.join(kit, 'skills-seed', 'demo');
  fs.mkdirSync(seed, { recursive: true });
  fs.writeFileSync(path.join(seed, 'SKILL.md'), '---\nname: demo\ndescription: demo skill\n---\nbody\n');
  assert.deepEqual(seedSkills(l2, kit), ['demo']);
  const dest = path.join(l2, 'skills', 'demo', 'SKILL.md');
  fs.appendFileSync(dest, '\n<!-- private edit -->\n');
  assert.deepEqual(seedSkills(l2, kit), []);
  assert.match(fs.readFileSync(dest, 'utf8'), /private edit/);
});

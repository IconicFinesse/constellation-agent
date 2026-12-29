// Phase 2B Step 4: the authoring kit seeds into the writable layer,
// version-stamped and idempotent.
import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { seedAuthoring, KIT_VERSION } from '../src/authoring';

test('authoring kit seeds, stamps, and leaves a current kit alone', () => {
  const l2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-kit-'));
  const first = seedAuthoring(l2, '/opt/ca/modules');
  assert.equal(first, 'seeded');
  const skill = path.join(l2, 'authoring', 'development', 'SKILL.md');
  assert.ok(fs.existsSync(skill), 'development skill seeded');
  assert.match(fs.readFileSync(skill, 'utf8'), /modules all the way\s+down/);
  assert.ok(fs.existsSync(path.join(l2, 'authoring', 'development', 'module-template', 'module.yaml')), 'template seeded');
  assert.ok(fs.existsSync(path.join(l2, 'authoring', 'reference-module', 'module.yaml')), 'reference source seeded');
  assert.equal(fs.readFileSync(path.join(l2, 'authoring', '.kit-version'), 'utf8').trim(), KIT_VERSION);

  // An agent-side edit to the seeded copy survives while the version stands.
  fs.appendFileSync(skill, '\n<!-- agent note -->\n');
  assert.equal(seedAuthoring(l2, '/opt/ca/modules'), 'current');
  assert.match(fs.readFileSync(skill, 'utf8'), /agent note/);
});

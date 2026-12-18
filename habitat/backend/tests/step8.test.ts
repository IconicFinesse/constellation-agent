// Fidelity Step 8 — password change (with session rotation), the
// provider override, the profile handle, and additive skill seeding.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { setupPassword, verifyPassword, issueToken, verifyToken, changePassword } from '../src/auth';
import { loadConfig, saveProviderOverride, applyProviderOverride } from '../src/config';
import { writeProfile, readProfile } from '../src/profile';
import { seedSkills } from '../src/authoring';

function tmp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-step8-'));
}

test('auth: changing the password rotates every session out', () => {
  const l1 = tmp();
  assert.equal(setupPassword(l1, 'first-password'), true);
  const token = issueToken(l1);
  assert.ok(token && verifyToken(l1, token));
  assert.equal(changePassword(l1, 'wrong-current', 'second-password').ok, false);
  assert.ok(verifyToken(l1, token!), 'a failed attempt changes nothing');
  const r = changePassword(l1, 'first-password', 'second-password');
  assert.equal(r.ok, true);
  assert.equal(verifyPassword(l1, 'first-password'), false);
  assert.equal(verifyPassword(l1, 'second-password'), true);
  assert.equal(verifyToken(l1, token!), false, 'the old token died with the secret rotation');
  const fresh = issueToken(l1);
  assert.ok(fresh && verifyToken(l1, fresh));
  assert.equal(changePassword(l1, 'second-password', 'short').ok, false, 'short passwords refused');
});

test('config: the provider override layers over config.json and persists', () => {
  const l1 = tmp();
  fs.writeFileSync(path.join(l1, 'config.json'), JSON.stringify({ providerUrl: 'https://base.example/v1/chat/completions', model: 'base-model' }));
  let cfg = applyProviderOverride(loadConfig(l1), l1);
  assert.equal(cfg.model, 'base-model');
  saveProviderOverride(l1, { model: 'ui-model', providerUrl: 'https://ui.example/v1/chat/completions' });
  cfg = applyProviderOverride(loadConfig(l1), l1);
  assert.equal(cfg.model, 'ui-model');
  assert.equal(cfg.providerHost, 'ui.example');
  // Brauk's file is untouched — the override lives in the service corner.
  const base = JSON.parse(fs.readFileSync(path.join(l1, 'config.json'), 'utf8')) as { model: string };
  assert.equal(base.model, 'base-model');
  assert.ok(fs.existsSync(path.join(l1, '.service', 'provider-config.json')));
});

test('profile: the handle is stored clean and merges like the rest', () => {
  const l2 = tmp();
  const p = writeProfile(l2, { displayName: 'Brauk', handle: '@brauk.w' });
  assert.equal(p.handle, 'brauk.w');
  const p2 = writeProfile(l2, { about: 'Montana.' });
  assert.equal(p2.handle, 'brauk.w', 'merge preserved the handle');
  assert.equal(readProfile(l2).displayName, 'Brauk');
});

test('authoring: skill seeding is additive and never overwrites', () => {
  const kit = tmp();
  const l2 = tmp();
  fs.mkdirSync(path.join(kit, 'skills-seed', 'pdf-report'), { recursive: true });
  fs.writeFileSync(path.join(kit, 'skills-seed', 'pdf-report', 'SKILL.md'), '---\nname: PDF Report\ndescription: seed\n---\nbody');
  assert.deepEqual(seedSkills(l2, kit), ['pdf-report']);
  // The agent edits its copy; a re-seed must not clobber it.
  fs.writeFileSync(path.join(l2, 'skills', 'pdf-report', 'SKILL.md'), 'EDITED');
  assert.deepEqual(seedSkills(l2, kit), []);
  assert.equal(fs.readFileSync(path.join(l2, 'skills', 'pdf-report', 'SKILL.md'), 'utf8'), 'EDITED');
});

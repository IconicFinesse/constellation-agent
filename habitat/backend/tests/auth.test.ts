import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { isConfigured, setupPassword, verifyPassword, issueToken, verifyToken } from '../src/auth';
import { validateTrailRecord } from '../src/types';
import { loadConfig, CONFIG_DEFAULTS } from '../src/config';

function tmpL1(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-l1-'));
}

test('setup writes a scrypt hash, never plaintext, and refuses a second setup', () => {
  const l1 = tmpL1();
  assert.equal(isConfigured(l1), false);
  assert.equal(setupPassword(l1, 'short'), false); // under 8 chars refused
  assert.equal(setupPassword(l1, 'correct horse battery'), true);
  assert.equal(isConfigured(l1), true);
  const raw = fs.readFileSync(path.join(l1, '.service', 'auth.json'), 'utf8');
  assert.ok(!raw.includes('correct horse'), 'password must never be stored in plaintext');
  assert.ok(raw.includes('scrypt:'));
  assert.equal(setupPassword(l1, 'another password'), false); // already configured
});

test('password verification accepts the right password and rejects others', () => {
  const l1 = tmpL1();
  setupPassword(l1, 'correct horse battery');
  assert.equal(verifyPassword(l1, 'correct horse battery'), true);
  assert.equal(verifyPassword(l1, 'wrong password'), false);
  assert.equal(verifyPassword(l1, ''), false);
});

test('tokens verify, reject tampering, and reject garbage', () => {
  const l1 = tmpL1();
  setupPassword(l1, 'correct horse battery');
  const token = issueToken(l1);
  assert.ok(token);
  assert.equal(verifyToken(l1, token as string), true);
  assert.equal(verifyToken(l1, (token as string).slice(0, -2) + 'xx'), false);
  assert.equal(verifyToken(l1, 'not-a-token'), false);
  assert.equal(verifyToken(l1, ''), false);
});

test('trail record validation accepts a well-formed record and rejects shape bugs', () => {
  const good = {
    turnId: 't-1', sessionId: 's-1', state: 'finished', startedTs: 1, endedTs: 2,
    outcome: 'answered', model: 'm', iterations: 3, prefixDigest: 'abc', steps: [],
  };
  assert.equal(validateTrailRecord(good), null);
  assert.ok(validateTrailRecord({ ...good, outcome: 'exploded' }));
  assert.ok(validateTrailRecord({ ...good, steps: 'nope' }));
  assert.ok(validateTrailRecord(null));
  assert.ok(validateTrailRecord({ ...good, turnId: '' }));
});

test('config falls back to product defaults with no file, and honors stated values', () => {
  const l1 = tmpL1();
  const dflt = loadConfig(l1);
  assert.equal(dflt.trailRingSize, CONFIG_DEFAULTS.trailRingSize);
  assert.equal(dflt.model, CONFIG_DEFAULTS.model);
  fs.writeFileSync(path.join(l1, 'config.json'), JSON.stringify({ model: 'custom-model', trailRingSize: 42 }));
  const cfg = loadConfig(l1);
  assert.equal(cfg.model, 'custom-model');
  assert.equal(cfg.trailRingSize, 42);
});

// DOX integration (2026-12-17): the layer rail seeds once and is never
// overwritten; the chain walks root→target in order; the turn context
// carries the rail plus situated docs, bounded.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { seedLayerRail, readChain, buildDoxContext, LAYER_RAIL } from '../src/dox';

function tmp(): string { return fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-dox-')); }

test('the layer rail seeds once and an edited rail is never overwritten', () => {
  const dir = tmp();
  assert.equal(seedLayerRail(dir), true);
  assert.equal(fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8'), LAYER_RAIL);
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# my edited rail\n');
  assert.equal(seedLayerRail(dir), false);
  assert.equal(fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8'), '# my edited rail\n');
});

test('readChain walks root to target, nearest last, skipping gaps', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# root\n');
  fs.mkdirSync(path.join(dir, 'spaces', 'den'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'spaces', 'den', 'AGENTS.md'), '# den rules\n');
  const chain = readChain(dir, ['spaces', 'den']);
  assert.deepEqual(chain.map((d) => d.display), ['L1/AGENTS.md', 'L1/spaces/den/AGENTS.md']);
  assert.match(chain[1].content, /den rules/);
  assert.deepEqual(readChain(tmp(), []), []);
});

test('buildDoxContext carries the rail, adds situated docs, and stays bounded', () => {
  const dir = tmp();
  seedLayerRail(dir);
  const plain = buildDoxContext({ dataDir: dir });
  assert.ok(plain);
  assert.match(plain!.text, /runs on DOX/);
  assert.match(plain!.text, /L1\/AGENTS\.md/);

  fs.mkdirSync(path.join(dir, 'spaces', 'den'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'spaces', 'den', 'AGENTS.md'), '# den rules\n');
  const situated = buildDoxContext({ dataDir: dir, spaceId: 'den' });
  assert.match(situated!.text, /den rules/);
  assert.match(situated!.note, /spaces\/den\/AGENTS\.md/);

  fs.writeFileSync(path.join(dir, 'AGENTS.md'), `# big\n${'x'.repeat(9000)}`);
  const capped = buildDoxContext({ dataDir: dir });
  assert.ok(capped!.text.length <= 6100, `block stays bounded (got ${capped!.text.length})`);
  assert.match(capped!.text, /truncated/);
  assert.equal(buildDoxContext({ dataDir: tmp() }), null);
});

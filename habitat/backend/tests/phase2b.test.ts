import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { toolByName, capText } from '../src/tools';
import { ensureRepo, noteChange, flushVersioning, isTrackedPath, readVersionLog, readFileHistory, readCommit } from '../src/versioning';

// Phase 2B Step 1: file_list (v1 parity), marked truncation, and the
// git-versioned writable layer (Time Travel's foundation).

test('capText cuts long payloads and marks the cut; short payloads pass through whole', () => {
  const long = 'x'.repeat(5000);
  const capped = capText(long, 4000);
  assert.equal(capped.length, 4000 + '\n[truncated]'.length);
  assert.ok(capped.endsWith('\n[truncated]'));
  assert.equal(capText('short', 4000), 'short');
  assert.equal(capText('x'.repeat(4000), 4000), 'x'.repeat(4000)); // exactly at the cap: no cut, no marker
});

test('file_list lists a folder with types and sizes, and stays inside the workspace', async () => {
  const l2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-l2-'));
  fs.mkdirSync(path.join(l2, 'docs'));
  fs.writeFileSync(path.join(l2, 'docs', 'a.txt'), 'hello');
  fs.writeFileSync(path.join(l2, 'top.md'), '# hi');
  const list = toolByName('file_list');
  assert.ok(list);
  // Paths are layered: empty lists L0/L1/L2; L2 is private writable.
  const root = await list.execute({}, { dataDir: l2 });
  const rootText = typeof root === 'string' ? root : root.text;
  assert.match(rootText, /L0\//);
  assert.match(rootText, /L1\//);
  assert.match(rootText, /L2\//);
  const l2root = await list.execute({ path: 'L2' }, { dataDir: l2 });
  const l2Text = typeof l2root === 'string' ? l2root : l2root.text;
  assert.match(l2Text, /docs\//);
  assert.match(l2Text, /top\.md \(4 bytes\)/);
  const docs = await list.execute({ path: 'docs' }, { dataDir: l2 });
  assert.match(typeof docs === 'string' ? docs : docs.text, /a\.txt \(5 bytes\)/);
  const escaped = await list.execute({ path: '../outside' }, { dataDir: l2 });
  assert.match(typeof escaped === 'string' ? escaped : escaped.text, /not found/);
});

test('versioning: changes inside modules/ and spaces/ become commits; other paths do not', async () => {
  const l2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-l2-'));
  await ensureRepo(l2);
  const log = () => execFileSync('git', ['-C', l2, 'log', '--oneline'], { encoding: 'utf8' }).trim().split('\n');
  assert.equal(log().length, 1); // the initial commit
  assert.match(log()[0], /versioning begins/);

  assert.equal(isTrackedPath('modules/brauk/x/store.ts'), true);
  assert.equal(isTrackedPath('modules/_core/x/store.ts', 'system'), true);
  assert.equal(isTrackedPath('modules/_core/x/store.ts', 'private'), false);
  assert.equal(isTrackedPath('/spaces/home/space.yaml'), true);
  assert.equal(isTrackedPath('sessions/s-1.json'), false);

  fs.mkdirSync(path.join(l2, 'modules', 'brauk', 'x'), { recursive: true });
  fs.writeFileSync(path.join(l2, 'modules', 'brauk', 'x', 'store.ts'), 'export {};');
  noteChange(l2, 'modules/brauk/x/store.ts', 'file_write');
  await flushVersioning();
  assert.equal(log().length, 2);
  assert.match(log()[0], /file_write: modules\/brauk\/x\/store\.ts/);
  const tracked = execFileSync('git', ['-C', l2, 'ls-files'], { encoding: 'utf8' });
  assert.match(tracked, /modules\/brauk\/x\/store\.ts/);

  // a change outside the tracked trees is not versioned
  fs.writeFileSync(path.join(l2, 'notes.txt'), 'untracked content');
  noteChange(l2, 'notes.txt', 'file_write');
  await flushVersioning();
  assert.equal(log().length, 2);

  // the read side (Phase 3 Step 4): structured entries, newest first
  const entries = await readVersionLog(l2, 10);
  assert.equal(entries.length, 2);
  assert.match(entries[1].subject, /versioning begins/);
  assert.ok(entries[0].hash.length === 8 && entries[0].ts > 0);
  assert.deepEqual(await readVersionLog(path.join(l2, 'no-repo-here'), 5), []);

  // Time Travel reads (Phase 3 Step 6): per-file history + commit detail
  const fileHist = await readFileHistory(l2, 'modules/brauk/x/store.ts');
  assert.equal(fileHist.length, 1);
  assert.deepEqual(await readFileHistory(l2, 'notes.txt'), []); // untracked tree
  const detail = await readCommit(l2, entries[0].hash);
  assert.ok(detail && detail.files.includes('modules/brauk/x/store.ts'));
  assert.match(detail.diff, /\+export \{\};/);
  assert.equal(await readCommit(l2, 'not-a-hash'), null);
  assert.equal(await readCommit(l2, 'deadbeef'), null);
});

test('versioning: a write that predates the repo still gets its own commit, not the initial one', async () => {
  const l2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-l2-'));
  // The dispatch order in production: the file lands first, noteChange after.
  fs.mkdirSync(path.join(l2, 'modules', 'probe'), { recursive: true });
  fs.writeFileSync(path.join(l2, 'modules', 'probe', 'first.txt'), 'born with the repo');
  noteChange(l2, 'modules/probe/first.txt', 'file_write');
  await flushVersioning();
  const log = execFileSync('git', ['-C', l2, 'log', '--oneline'], { encoding: 'utf8' }).trim().split('\n');
  assert.equal(log.length, 2);
  assert.match(log[0], /file_write: modules\/probe\/first\.txt/);
  assert.match(log[1], /versioning begins/);
  const firstCommitFiles = execFileSync('git', ['-C', l2, 'show', '--name-only', '--format=', 'HEAD~1'], { encoding: 'utf8' });
  assert.equal(firstCommitFiles.trim(), ''); // the initial commit is empty
});

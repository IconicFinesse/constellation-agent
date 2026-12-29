// Fidelity Step 7 — the file manager's write surface (confinement
// included) and Time Travel's operations (preview, travel with the
// old head preserved, revert as a new history point).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { writeFileText, createFolder, renamePath, copyPaths, deletePaths, readFileForEdit, collectZipEntries } from '../src/files';
import { createZip, readZip } from '../src/zip';
import { noteChange, flushVersioning, readVersionLogDetailed, previewTravel, travelTo, revertCommit } from '../src/versioning';

function tmpL2(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-step7-'));
}

test('files: the write surface works and stays confined', () => {
  const l2 = tmpL2();
  assert.equal(createFolder(l2, 'notes').ok, true);
  assert.equal(writeFileText(l2, 'notes/a.txt', 'hello').ok, true);
  assert.equal(fs.readFileSync(path.join(l2, 'notes', 'a.txt'), 'utf8'), 'hello');
  assert.equal(writeFileText(l2, 'notes/a.txt', 'overwritten').ok, true);
  const edit = readFileForEdit(l2, 'notes/a.txt');
  assert.ok(edit && !('binary' in edit) && edit.content === 'overwritten');
  assert.equal(renamePath(l2, 'notes/a.txt', 'notes/b.txt').ok, true);
  assert.equal(copyPaths(l2, ['notes/b.txt'], '').ok, true);
  assert.ok(fs.existsSync(path.join(l2, 'b.txt')));
  assert.equal(deletePaths(l2, ['b.txt']).ok, true);
  // Confinement: escapes and self-moves fail, nothing lands outside.
  assert.equal(writeFileText(l2, '../escape.txt', 'x').ok, false);
  assert.equal(createFolder(l2, '../escape-dir').ok, false);
  assert.equal(renamePath(l2, 'notes/b.txt', 'notes').ok, false, 'cannot overwrite a folder');
  assert.equal(deletePaths(l2, ['']).ok, false, 'the layer root is not deletable');
  assert.ok(!fs.existsSync(path.join(l2, '..', 'escape.txt')));
  // ZIP collection: a folder zips under its own name.
  const entries = collectZipEntries(l2, 'notes');
  assert.ok(entries && entries.some((e) => e.name === 'notes/b.txt'));
  const back = readZip(createZip(entries!));
  assert.equal(back.find((e) => e.name === 'notes/b.txt')?.data.toString('utf8'), 'overwritten');
});

test('time travel: preview, travel with preservation, and revert', async () => {
  const l2 = tmpL2();
  const file = path.join(l2, 'spaces', 'home', 'space.yaml');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'title: First\n');
  noteChange(l2, 'spaces/home', 'seed one');
  await flushVersioning();
  fs.writeFileSync(file, 'title: Second\n');
  noteChange(l2, 'spaces/home', 'seed two');
  await flushVersioning();

  const log = await readVersionLogDetailed(l2, 10);
  assert.ok(log.length >= 2, `expected history, got ${log.length}`);
  const newest = log[0];
  const older = log.find((e) => e.subject.includes('seed one'));
  assert.ok(older, 'the first seed commit is in the log');
  assert.ok(newest.files.some((f) => f.path === 'spaces/home/space.yaml' && f.status === 'M'), 'the detailed log carries file changes');

  const preview = await previewTravel(l2, older!.hash);
  assert.ok(preview && preview.files.some((f) => f.path === 'spaces/home/space.yaml'));
  assert.ok(preview!.diff.includes('Second'), 'the preview diff shows what would change');

  const travelled = await travelTo(l2, older!.hash);
  assert.ok(travelled.ok, travelled.ok ? '' : travelled.error);
  assert.equal(fs.readFileSync(file, 'utf8'), 'title: First\n', 'travel rewound the file');
  assert.ok(travelled.ok && travelled.preservedHead, 'the head we left is preserved');

  const forward = await travelTo(l2, (travelled as { preservedHead: string }).preservedHead);
  assert.ok(forward.ok);
  assert.equal(fs.readFileSync(file, 'utf8'), 'title: Second\n', 'forward travel returns to the preserved head');

  const reverted = await revertCommit(l2, newest.hash);
  assert.ok(reverted.ok, reverted.ok ? '' : reverted.error);
  assert.equal(fs.readFileSync(file, 'utf8'), 'title: First\n', 'revert undid the newest change as a new point');
  const log2 = await readVersionLogDetailed(l2, 10);
  assert.ok(log2[0].subject.toLowerCase().includes('revert'), 'the revert is the new head');
});

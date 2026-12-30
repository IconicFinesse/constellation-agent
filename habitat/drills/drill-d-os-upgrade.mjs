#!/usr/bin/env node
// Drill D helper — pre-OS Desktop/Space schema upgrade and rollback checks.
// Runs only against a scratch L2 copy (paths come from the bash drill); it
// never imports anything from /l1 or the deploy tree and needs no network.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const habitat = path.resolve(process.env.HABITAT_DIR || path.join(path.dirname(new URL(import.meta.url).pathname), '..'));
const l2 = process.env.L2_DIR;
const backup = process.env.BACKUP_DIR;
const snapshotFile = process.env.SNAPSHOT_FILE;
const phase = process.argv[2] || 'upgrade';

if (!l2 || !backup || !snapshotFile) {
  console.error('drill-d-os-upgrade.mjs needs L2_DIR, BACKUP_DIR and SNAPSHOT_FILE');
  process.exit(2);
}

function distModule(name) {
  const candidates = [
    path.join(habitat, 'backend', 'dist', `${name}.js`),
    path.join(habitat, 'backend', 'dist', 'src', `${name}.js`),
  ];
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) {
    throw new Error(`compiled backend module not found for ${name} (looked in ${candidates.join(', ')}); build backend first`);
  }
  return require(found);
}

const dashboard = distModule('dashboard');
const spaces = distModule('spaces');
const versioning = distModule('versioning');

const pass = (msg) => console.log(`PASS ${msg}`);
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

const liveDesktop = path.join(l2, 'dashboard', 'layout.json');
const backupDesktop = path.join(backup, 'dashboard', 'layout.json');
const liveSpaceDir = path.join(l2, 'spaces', 'legacy-lab');
const backupSpaceDir = path.join(backup, 'spaces', 'legacy-lab');
const liveSpaceYaml = path.join(liveSpaceDir, 'space.yaml');
const backupSpaceYaml = path.join(backupSpaceDir, 'space.yaml');
const liveFutureDesktopDir = path.join(l2, 'future-desktop');
const liveFutureDesktop = path.join(liveFutureDesktopDir, 'dashboard', 'layout.json');
const backupFutureDesktop = path.join(backup, 'future-desktop', 'dashboard', 'layout.json');
const liveFutureSpaceRoot = path.join(l2, 'future-space');
const liveFutureSpaceYaml = path.join(liveFutureSpaceRoot, 'spaces', 'future-lab', 'space.yaml');
const backupFutureSpaceYaml = path.join(backup, 'future-space', 'spaces', 'future-lab', 'space.yaml');

const EXPECTED_LEGACY_DESKTOP = {
  version: 1,
  tiles: [
    { instance: 'welcome', type: '_core/dashboard-welcome:welcome', span: 4 },
    { instance: 'reference', type: '_core/reference:reference', span: 2, hidden: true },
    { instance: 'spaces', type: '_core/spaces:spaces', span: 4 },
  ],
};
const EXPECTED_DESKTOP = {
  version: 2,
  widgets: [
    { instance: 'welcome', type: '_core/dashboard-welcome:welcome', span: 4 },
    { instance: 'reference', type: '_core/reference:reference', span: 2, hidden: true },
    { instance: 'spaces', type: '_core/spaces:spaces', span: 4 },
  ],
  shortcuts: [],
};
const EXPECTED_SPACE_LAYOUT = {
  notes: { position: '2,1', size: '6x3' },
  clock: { position: '8,1', size: '4x3', minimized: true },
  links: { position: '2,4', size: '8x2' },
};
const EXPECTED_SPACE_SURFACES = [
  { instance: 'notes', owner: 'space', kind: 'space-native-widget', placement: { canvas: { position: '2,1', size: '6x3' } } },
  { instance: 'clock', owner: 'space', kind: 'space-native-widget', placement: { canvas: { position: '8,1', size: '4x3', minimized: true } } },
  { instance: 'links', owner: 'space', kind: 'space-native-widget', placement: { canvas: { position: '2,4', size: '8x2' } } },
];

function assertBackupUntouched() {
  assert.equal(fs.readFileSync(backupDesktop, 'utf8'), JSON.stringify(EXPECTED_LEGACY_DESKTOP, null, 2) + '\n');
  assert.equal(sha(backupDesktop), sha(path.join(backup, 'dashboard', 'layout.json')));
  assert.equal(fs.readFileSync(liveFutureDesktop, 'utf8'), fs.readFileSync(backupFutureDesktop, 'utf8'));
  assert.equal(fs.readFileSync(liveFutureSpaceYaml, 'utf8'), fs.readFileSync(backupFutureSpaceYaml, 'utf8'));
}

function migrateDesktop() {
  const rawLegacy = fs.readFileSync(liveDesktop, 'utf8');
  assert.deepEqual(JSON.parse(rawLegacy), EXPECTED_LEGACY_DESKTOP, 'pre-upgrade Desktop fixture must be legacy v1');
  assert.match(rawLegacy, /"version":\s*1/);
  assert.match(rawLegacy, /"tiles":\s*\[/);

  const migrated = dashboard.readLayout(l2);
  assert.deepEqual(migrated, EXPECTED_DESKTOP);
  assert.deepEqual(dashboard.migrateLegacyLayout(EXPECTED_LEGACY_DESKTOP), EXPECTED_DESKTOP);
  const onDisk = JSON.parse(fs.readFileSync(liveDesktop, 'utf8'));
  assert.deepEqual(onDisk, EXPECTED_DESKTOP);
  assert.equal(onDisk.version, 2);
  assert.equal(Object.prototype.hasOwnProperty.call(onDisk, 'tiles'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(onDisk, 'widgets'), true);
  assert.equal(Object.prototype.hasOwnProperty.call(onDisk, 'shortcuts'), true);
  assert.deepEqual(onDisk.widgets.map((w) => w.instance), ['welcome', 'reference', 'spaces']);
  assert.deepEqual(onDisk.widgets.map((w) => w.type), [
    '_core/dashboard-welcome:welcome',
    '_core/reference:reference',
    '_core/spaces:spaces',
  ]);
  assert.deepEqual(onDisk.widgets.map((w) => w.span), [4, 2, 4]);
  assert.equal(onDisk.widgets[1].hidden, true);
  return migrated;
}

function migrateSpace() {
  const rawLegacy = fs.readFileSync(liveSpaceYaml, 'utf8');
  assert.equal(rawLegacy, fs.readFileSync(backupSpaceYaml, 'utf8'), 'space fixture must start from pre-upgrade backup content');
  assert.doesNotMatch(rawLegacy, /^version:/m, 'legacy space fixture has no explicit version (schema v1)');
  assert.match(rawLegacy, /^widget_order:/m);
  assert.match(rawLegacy, /^layout:/m);

  const store = new spaces.SpacesStore(l2);
  const readLegacy = store.read('legacy-lab');
  assert.ok(readLegacy, 'legacy space is readable');
  assert.equal(readLegacy.version, 2, 'legacy record reads as v2 Canvas model in memory');
  assert.equal(readLegacy.mode, 'canvas');
  assert.equal(readLegacy.focused, null);
  assert.deepEqual(readLegacy.order, ['notes', 'clock', 'links']);
  assert.deepEqual(readLegacy.layout, EXPECTED_SPACE_LAYOUT);
  assert.deepEqual(readLegacy.surfaces, EXPECTED_SPACE_SURFACES);
  assert.equal(fs.readFileSync(liveSpaceYaml, 'utf8'), rawLegacy, 'reading a legacy space never rewrites it');
  const widgetHashes = ['notes.yaml', 'clock.ts', 'links.yaml'].map((f) => sha(path.join(liveSpaceDir, 'widgets', f)));

  // First write migrates the record to schema v2 (mode stays Canvas unless changed).
  const written = store.setMode('legacy-lab', 'canvas');
  assert.ok(written, 'space write succeeded');
  const text = fs.readFileSync(liveSpaceYaml, 'utf8');
  assert.match(text, /^version: 2$/m, 'written space declares schema v2');
  assert.doesNotMatch(text, /^version: 1$/m);
  assert.match(text, /^mode: canvas$/m);
  assert.match(text, /^surfaces: /m);
  assert.match(text, /^widget_order:/m);
  assert.match(text, /^layout:/m);
  const reread = new spaces.SpacesStore(l2).read('legacy-lab');
  assert.ok(reread);
  assert.equal(reread.version, 2);
  assert.equal(reread.mode, 'canvas');
  assert.equal(reread.focused, null);
  assert.deepEqual(reread.order, ['notes', 'clock', 'links']);
  assert.deepEqual(reread.layout, EXPECTED_SPACE_LAYOUT);
  assert.deepEqual(reread.surfaces, EXPECTED_SPACE_SURFACES);
  for (const [i, f] of ['notes.yaml', 'clock.ts', 'links.yaml'].entries()) {
    assert.equal(sha(path.join(liveSpaceDir, 'widgets', f)), widgetHashes[i], `widget file ${f} preserved`);
  }
  return { layout: reread.layout, surfaces: reread.surfaces, order: reread.order, mode: reread.mode, focused: reread.focused, text };
}

function checkFutureRefusal() {
  const futureDesktopRaw = fs.readFileSync(liveFutureDesktop, 'utf8');
  assert.equal(futureDesktopRaw, fs.readFileSync(backupFutureDesktop, 'utf8'));
  assert.throws(() => dashboard.readLayout(liveFutureDesktopDir), /newer than this habitat supports/);
  assert.equal(fs.readFileSync(liveFutureDesktop, 'utf8'), futureDesktopRaw, 'future Desktop layout untouched byte-for-byte');

  const futureSpaceRaw = fs.readFileSync(liveFutureSpaceYaml, 'utf8');
  assert.equal(futureSpaceRaw, fs.readFileSync(backupFutureSpaceYaml, 'utf8'));
  const schema = spaces.validateSpaceYamlSchema(futureSpaceRaw);
  assert.equal(schema.version, 99);
  assert.match(schema.error ?? '', /newer than this habitat supports/);
  const futureStore = new spaces.SpacesStore(liveFutureSpaceRoot);
  assert.throws(() => futureStore.read('future-lab'), /newer than this habitat supports/);
  assert.throws(() => futureStore.setLayout('future-lab', {}), /newer than this habitat supports/);
  assert.equal(futureStore.list().length, 0, 'future space is not listed as writable');
  assert.equal(fs.readFileSync(liveFutureSpaceYaml, 'utf8'), futureSpaceRaw, 'future space untouched byte-for-byte');
}

function migrationGitEvidence() {
  if (!fs.existsSync(path.join(l2, '.git'))) return;
  const desktopLog = execFileSync('git', ['-C', l2, 'log', '--format=%s', '--', 'dashboard/layout.json'], { encoding: 'utf8' });
  assert.match(desktopLog, /desktop migrate v1 -> v2/);
  const spaceLog = execFileSync('git', ['-C', l2, 'log', '--format=%s', '--', 'spaces/legacy-lab/space.yaml'], { encoding: 'utf8' });
  assert.match(spaceLog, /spaces write: spaces\/legacy-lab\/space\.yaml/);
}

async function main() {
  if (phase === 'upgrade') {
    assert.deepEqual(JSON.parse(fs.readFileSync(backupDesktop, 'utf8')), EXPECTED_LEGACY_DESKTOP);
    assert.equal(fs.readFileSync(backupSpaceYaml, 'utf8'), fs.readFileSync(liveSpaceYaml, 'utf8'));
    assertBackupUntouched();

    const desktop = migrateDesktop();
    pass('desktop legacy v1 -> v2 migration preserved 3 placements (order, types, spans, hidden, instance ids)');
    await versioning.flushVersioning();

    const space = migrateSpace();
    pass('space legacy v1 -> v2 migration preserved 3 surfaces (order, Canvas placements, minimized, widget files)');

    checkFutureRefusal();
    pass('future Desktop schema version 9 refused and left byte-for-byte untouched');
    pass('future Space schema version 99 refused and left byte-for-byte untouched');

    await versioning.flushVersioning();
    migrationGitEvidence();
    pass('versioned L2 commits recorded the Desktop v1 -> v2 migration and Space write');

    fs.writeFileSync(snapshotFile, JSON.stringify({
      desktop,
      space,
      desktopText: fs.readFileSync(liveDesktop, 'utf8'),
    }, null, 2));
    assertBackupUntouched();
    pass('pre-upgrade backup fixtures remained unchanged after migration');
    return;
  }

  if (phase === 'rollback') {
    // The shell restored live from backup before this phase; prove the copies are v1 again.
    assert.equal(fs.readFileSync(liveDesktop, 'utf8'), fs.readFileSync(backupDesktop, 'utf8'));
    assert.equal(fs.readFileSync(liveSpaceYaml, 'utf8'), fs.readFileSync(backupSpaceYaml, 'utf8'));
    assert.deepEqual(JSON.parse(fs.readFileSync(liveDesktop, 'utf8')), EXPECTED_LEGACY_DESKTOP);
    assert.doesNotMatch(fs.readFileSync(liveSpaceYaml, 'utf8'), /^version: 2$/m);
    assert.equal(sha(liveDesktop), sha(backupDesktop));
    assert.equal(sha(liveSpaceYaml), sha(backupSpaceYaml));
    pass('rollback restored pre-upgrade v1 Desktop and Space layouts from backup copies');

    const expected = JSON.parse(fs.readFileSync(snapshotFile, 'utf8'));
    const desktopAgain = migrateDesktop();
    assert.deepEqual(desktopAgain, EXPECTED_DESKTOP);
    assert.deepEqual(desktopAgain, expected.desktop);
    await versioning.flushVersioning();
    const spaceAgain = migrateSpace();
    assert.deepEqual(spaceAgain, expected.space);
    assert.equal(fs.readFileSync(liveDesktop, 'utf8'), expected.desktopText, 're-migrated Desktop is deterministic');
    assert.equal(spaceAgain.text, expected.space.text, 're-migrated Space YAML is deterministic');
    assert.equal(Object.prototype.hasOwnProperty.call(JSON.parse(fs.readFileSync(liveDesktop, 'utf8')), 'tiles'), false);
    assert.match(fs.readFileSync(liveSpaceYaml, 'utf8'), /^version: 2$/m);
    assert.doesNotMatch(fs.readFileSync(liveSpaceYaml, 'utf8'), /^version: 1$/m);
    await versioning.flushVersioning();
    migrationGitEvidence();
    pass('re-migration after rollback produced identical v2 records without mixed schemas');
    return;
  }

  throw new Error(`unknown phase: ${phase}`);
}

main().catch((err) => {
  console.error(`FAIL ${err instanceof Error ? err.stack || err.message : String(err)}`);
  process.exit(1);
});

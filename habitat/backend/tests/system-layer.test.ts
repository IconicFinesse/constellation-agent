// The editable system layer: verified local bundle bootstrap, sparse
// product checkout, fast-forward/merge transaction semantics, conflict
// preservation, module reset, export audit and no private history.
import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { SystemLayer, normalizeProductPath } from '../src/system-layer';
import { importProduct } from '../src/import-product';
import { migrateLayered } from '../src/migrate-layered';
import { travelTo } from '../src/versioning';

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' } }).trim();
}

function productRepo(root: string): void {
  fs.mkdirSync(root, { recursive: true });
  git(root, ['init', '-q', '-b', 'main']);
  git(root, ['config', 'user.name', 'Release Builder']);
  git(root, ['config', 'user.email', 'release@localhost']);
  writeProduct(root, 'modules/_core/demo/module.yaml', 'title: Demo\nview: view.html\n');
  writeProduct(root, 'modules/_core/demo/view.html', '<p>release one</p>\n');
  writeProduct(root, 'modules/_core/demo/style.css', '.one{}\n');
  writeProduct(root, 'authoring/development/SKILL.md', '# authoring one\n');
  writeProduct(root, 'root/AGENTS.md', '# product rail one\n');
  writeProduct(root, 'starter/dashboard/layout.json', '{"version":2,"widgets":[],"shortcuts":[]}\n');
  writeProduct(root, 'README.md', '# public source repository, outside the runtime product paths\n');
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'release one']);
}

function writeProduct(root: string, rel: string, content: string): void {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

function release(factory: string, repo: string, version: string): string {
  const commit = git(repo, ['rev-parse', 'HEAD']);
  const bundle = path.join(factory, 'product.bundle');
  try { fs.unlinkSync(bundle); } catch { /* first release */ }
  git(repo, ['bundle', 'create', bundle, 'HEAD']);
  fs.writeFileSync(path.join(factory, 'product-release.json'), JSON.stringify({ version, commit }), 'utf8');
  return commit;
}

function fixture(): { data: string; factory: string; repo: string; layer: SystemLayer; commit: string } {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-system-'));
  const data = path.join(base, 'l2');
  const factory = path.join(base, 'factory');
  const repo = path.join(base, 'source');
  fs.mkdirSync(data, { recursive: true });
  fs.mkdirSync(factory, { recursive: true });
  fs.mkdirSync(path.join(data, 'modules', 'brauk'), { recursive: true });
  fs.writeFileSync(path.join(data, 'modules', 'brauk', 'PRIVATE-CANARY'), 'never-product\n');
  productRepo(repo);
  const commit = release(factory, repo, '0.103.0');
  const layer = new SystemLayer({ dataDir: data, factoryRoot: factory });
  layer.setValidator(async (candidate: string) => {
    if (fs.readFileSync(path.join(candidate, 'modules', '_core', 'demo', 'view.html'), 'utf8').includes('BROKEN')) {
      throw new Error('validation failed: broken fixture');
    }
  });
  return { data, factory, repo, layer, commit };
}

test('bootstrap is one verified sparse checkout; repeat boot and fetch never reset edits', async () => {
  const { data, repo, layer, commit } = fixture();
  const boot = await layer.bootstrap();
  assert.equal(boot.available, true, boot.message ?? 'bootstrap unavailable');
  assert.equal(boot.state, 'current');
  assert.equal(boot.liveCommit, commit.slice(0, 8));
  assert.equal(boot.seededCommit, commit.slice(0, 8));
  assert.equal(fs.readFileSync(path.join(data, 'system', 'modules', '_core', 'demo', 'view.html'), 'utf8'), '<p>release one</p>\n');
  assert.ok(fs.existsSync(path.join(data, 'system', 'starter', 'dashboard', 'layout.json')));
  assert.ok(!fs.existsSync(path.join(data, 'system', 'README.md')), 'sparse checkout excludes non-product paths');
  assert.ok(!fs.existsSync(path.join(data, 'system', 'AGENTS.md')), 'repository root AGENTS is not the runtime product rail');
  const remote = git(path.join(data, 'system'), ['remote', 'get-url', 'origin']);
  assert.ok(remote.startsWith('/'), 'origin is a local factory bundle, not a public remote');
  assert.equal(git(path.join(data, 'system'), ['status', '--porcelain']), '');
  // A second bootstrap leaves an existing live change untouched.
  writeProduct(path.join(data, 'system'), 'authoring/development/SKILL.md', '# locally edited\n');
  const again = await layer.bootstrap();
  assert.equal(again.state, 'current');
  assert.equal(fs.readFileSync(path.join(data, 'system', 'authoring', 'development', 'SKILL.md'), 'utf8'), '# locally edited\n');
  assert.equal(fs.existsSync(path.join(data, 'modules', 'brauk', 'PRIVATE-CANARY')), true);
});

test('unedited product fast-forwards on a new local bundle before normal scan', async () => {
  const { data, factory, repo, layer } = fixture();
  await layer.bootstrap();
  writeProduct(repo, 'modules/_core/demo/view.html', '<p>release two</p>\n');
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'release two']);
  const commit2 = release(factory, repo, '0.103.1');
  const next = new SystemLayer({ dataDir: data, factoryRoot: factory });
  next.setValidator(async (candidate: string) => {
    if (fs.readFileSync(path.join(candidate, 'modules', '_core', 'demo', 'view.html'), 'utf8').includes('BROKEN')) throw new Error('validation failed: broken fixture');
  });
  const status = await next.prepareBoot();
  assert.equal(status.state, 'current');
  assert.equal(status.action, 'fast-forwarded');
  assert.equal(status.liveCommit, commit2.slice(0, 8));
  assert.equal(status.seededCommit, commit2.slice(0, 8));
  assert.equal(fs.readFileSync(path.join(data, 'system', 'modules', '_core', 'demo', 'view.html'), 'utf8'), '<p>release two</p>\n');
});

test('local product commit waits, can defer, and merges by request with both parents', async () => {
  const { data, factory, repo, layer } = fixture();
  await layer.bootstrap();
  const edited = await layer.editChangeset([
    { path: 'modules/_core/demo/style.css', content: '.mine{}\n' },
    { path: 'authoring/development/SKILL.md', content: '# local two-file edit\n' },
  ], 'system: local improvement');
  assert.equal(edited.files.length, 2);
  writeProduct(repo, 'modules/_core/demo/view.html', '<p>release two</p>\n');
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'release two']);
  release(factory, repo, '0.103.1');
  const next = new SystemLayer({ dataDir: data, factoryRoot: factory });
  const pending = await next.prepareBoot();
  assert.equal(pending.state, 'pending');
  assert.equal(pending.localCommits, 1);
  assert.ok(pending.changedPaths.includes('authoring/development/SKILL.md'));
  assert.ok(pending.releaseChangedPaths.includes('modules/_core/demo/view.html'));
  assert.equal(fs.readFileSync(path.join(data, 'system', 'modules', '_core', 'demo', 'view.html'), 'utf8'), '<p>release one</p>\n', 'pending never changes live');
  const deferred = await next.deferUpdate();
  assert.equal(deferred.state, 'deferred');
  const quiet = await new SystemLayer({ dataDir: data, factoryRoot: factory }).prepareBoot();
  assert.equal(quiet.state, 'deferred');
  const requested = await next.requestUpdate();
  assert.equal(requested.state, 'requested');
  const merged = await new SystemLayer({ dataDir: data, factoryRoot: factory }).prepareBoot();
  assert.equal(merged.state, 'current');
  assert.equal(merged.action, 'merged');
  assert.equal(fs.readFileSync(path.join(data, 'system', 'modules', '_core', 'demo', 'style.css'), 'utf8'), '.mine{}\n');
  assert.equal(fs.readFileSync(path.join(data, 'system', 'modules', '_core', 'demo', 'view.html'), 'utf8'), '<p>release two</p>\n');
  const parents = git(path.join(data, 'system'), ['show', '-s', '--format=%P', 'HEAD']).split(/\s+/);
  assert.equal(parents.length, 2, 'merge commit preserves local and released history');
  const product = path.join(data, 'system', '.git');
  assert.ok(fs.existsSync(product));
  assert.equal(fs.existsSync(path.join(data, '.git')), false, 'private data is not a product repo');
});

test('conflicting release never clobbers live; take-shipped resolves one module', async () => {
  const { data, factory, repo, layer } = fixture();
  await layer.bootstrap();
  await layer.editChangeset([{ path: 'modules/_core/demo/view.html', content: '<p>my edit</p>\n' }], 'system: my edit');
  writeProduct(repo, 'modules/_core/demo/view.html', '<p>their edit</p>\n');
  writeProduct(repo, 'modules/_core/demo/style.css', '.their{}\n');
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'conflicting release']);
  const commit2 = release(factory, repo, '0.103.1');
  const next = new SystemLayer({ dataDir: data, factoryRoot: factory });
  const pending = await next.prepareBoot();
  assert.equal(pending.state, 'pending');
  await next.requestUpdate();
  const merge = await new SystemLayer({ dataDir: data, factoryRoot: factory }).prepareBoot();
  assert.equal(merge.state, 'conflict');
  assert.ok(merge.message && /merge conflict/.test(merge.message));
  assert.equal(fs.readFileSync(path.join(data, 'system', 'modules', '_core', 'demo', 'view.html'), 'utf8'), '<p>my edit</p>\n');
  assert.equal(git(path.join(data, 'system'), ['status', '--porcelain']), '');
  const taken = await next.takeShippedModule('modules/_core/demo');
  assert.equal(taken.path, 'modules/_core/demo');
  assert.equal(fs.readFileSync(path.join(data, 'system', 'modules', '_core', 'demo', 'view.html'), 'utf8'), '<p>their edit</p>\n');
  assert.equal(fs.readFileSync(path.join(data, 'system', 'modules', '_core', 'demo', 'style.css'), 'utf8'), '.their{}\n');
  // The shipped copy's tree matches the offered target; seeded remains one until accepted.
  assert.equal(git(path.join(data, 'system'), ['rev-parse', 'refs/ca2/seeded']), layer.release!.commit);
  assert.equal(commit2.length, 40);
});

test('invalid candidate and dirty tree leave previous live byte-identical', async () => {
  const { data, factory, repo, layer } = fixture();
  await layer.bootstrap();
  writeProduct(repo, 'modules/_core/demo/view.html', 'BROKEN\n');
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'broken release']);
  release(factory, repo, '0.103.1');
  const next = new SystemLayer({ dataDir: data, factoryRoot: factory });
  next.setValidator(async (candidate: string) => {
    if (fs.readFileSync(path.join(candidate, 'modules', '_core', 'demo', 'view.html'), 'utf8').includes('BROKEN')) throw new Error('validation failed: broken fixture');
  });
  const result = await next.prepareBoot();
  assert.equal(result.state, 'error');
  assert.ok(result.message && /validation failed/.test(result.message), result.message ?? '');
  assert.equal(fs.readFileSync(path.join(data, 'system', 'modules', '_core', 'demo', 'view.html'), 'utf8'), '<p>release one</p>\n');
  assert.equal(git(path.join(data, 'system'), ['rev-parse', 'refs/ca2/seeded']), layer.release!.commit);
  // Uncommitted product path is reported as dirty, never auto-committed.
  const second = fixture();
  await second.layer.bootstrap();
  writeProduct(path.join(second.data, 'system'), 'authoring/development/SKILL.md', '# dirty\n');
  writeProduct(second.repo, 'modules/_core/demo/view.html', '<p>two</p>\n');
  git(second.repo, ['add', '-A']);
  git(second.repo, ['commit', '-q', '-m', 'two']);
  release(second.factory, second.repo, '0.103.1');
  const dirty = await new SystemLayer({ dataDir: second.data, factoryRoot: second.factory }).prepareBoot();
  assert.equal(dirty.state, 'dirty');
  assert.equal(fs.readFileSync(path.join(second.data, 'system', 'authoring', 'development', 'SKILL.md'), 'utf8'), '# dirty\n');
});

test('status localLog lists local product commits and paths since the accepted release', async () => {
  const { data, layer } = fixture();
  await layer.bootstrap();
  await layer.editChangeset([{ path: 'modules/_core/demo/view.html', content: '<p>one</p>\n' }], 'system: local one');
  await layer.editChangeset([
    { path: 'modules/_core/demo/style.css', content: '.two{}\n' },
    { path: 'authoring/development/SKILL.md', content: '# local two\n' },
  ], 'system: local two');
  const status = await layer.status();
  assert.equal(status.localCommits, 2);
  assert.equal(status.localLog.length, 2);
  assert.equal(status.localLog[0].subject, 'system: local two');
  assert.deepEqual(status.localLog[0].paths.sort(), ['authoring/development/SKILL.md', 'modules/_core/demo/style.css']);
  assert.equal(status.localLog[1].subject, 'system: local one');
  assert.deepEqual(status.localLog[1].paths, ['modules/_core/demo/view.html']);
  assert.match(status.localLog[0].hash, /^[0-9a-f]{7,}$/);
  assert.ok(fs.existsSync(path.join(data, 'system')));
});

test('reset module and whole product are recoverable commits; export audits product paths', async () => {
  const { data, layer, commit } = fixture();
  await layer.bootstrap();
  await layer.editChangeset([{ path: 'modules/_core/demo/view.html', content: '<p>changed</p>\n' }], 'system: change view');
  const reset = await layer.resetModule('modules/_core/demo');
  assert.equal(reset.path, 'modules/_core/demo');
  assert.equal(fs.readFileSync(path.join(data, 'system', 'modules', '_core', 'demo', 'view.html'), 'utf8'), '<p>release one</p>\n');
  const count = Number(git(path.join(data, 'system'), ['rev-list', '--count', 'refs/ca2/seeded..live']));
  assert.equal(count, 2, 'edit and reset both stay in history');
  await layer.editChangeset([{ path: 'authoring/development/SKILL.md', content: '# changed kit\n' }], 'system: edit kit');
  const restored = await layer.resetAllProduct();
  assert.ok(restored.commit.length === 8);
  assert.equal(fs.readFileSync(path.join(data, 'system', 'authoring', 'development', 'SKILL.md'), 'utf8'), '# authoring one\n');
  // Allowed export contains real product history and no private fixture content.
  await layer.editChangeset([{ path: 'authoring/development/SKILL.md', content: '# exportable\n' }], 'system: exportable');
  const bundle = await layer.exportBundle();
  assert.ok(bundle.length > 100);
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-export-'));
  fs.writeFileSync(path.join(dest, 'p.bundle'), bundle);
  const heads = git(dest, ['bundle', 'list-heads', path.join(dest, 'p.bundle')]);
  assert.match(heads, /refs\/heads\/live/);
  assert.match(heads, /refs\/ca2\/seeded/);
  const destRepo = path.join(dest, 'exported');
  fs.mkdirSync(destRepo);
  git(destRepo, ['init', '-q', '-b', 'main']);
  git(destRepo, ['fetch', '-q', path.join(dest, 'p.bundle'), 'refs/heads/live:refs/heads/ca/system-live']);
  git(destRepo, ['checkout', '-q', 'ca/system-live']);
  const files = git(destRepo, ['ls-files']);
  assert.ok(files.includes('modules/_core/demo/view.html'));
  assert.ok(!bundle.toString('utf8').includes('PRIVATE-CANARY'));
  assert.equal(commit.length, 40);
  // A manually forced non-product path in local history refuses export.
  writeProduct(path.join(data, 'system'), 'private-canary.txt', 'PRIVATE-CANARY\n');
  const blob = git(path.join(data, 'system'), ['hash-object', '-w', 'private-canary.txt']);
  git(path.join(data, 'system'), ['update-index', '--add', '--cacheinfo', `100644,${blob},private-canary.txt`]);
  git(path.join(data, 'system'), ['commit', '-q', '-m', 'accidental private path']);
  await assert.rejects(() => layer.exportBundle(), /non-product paths/);
});

test('product Time Travel and revert validate before moving live and can restore the accepted release', async () => {
  const { data, factory, repo, layer, commit } = fixture();
  await layer.bootstrap();
  const edit = await layer.editChangeset([{ path: 'authoring/development/SKILL.md', content: '# local edit\n' }], 'system: edit kit');
  assert.equal(fs.readFileSync(path.join(data, 'system', 'authoring', 'development', 'SKILL.md'), 'utf8'), '# local edit\n');
  const reverted = await layer.revertProductCommit(edit.commit);
  assert.equal(fs.readFileSync(path.join(data, 'system', 'authoring', 'development', 'SKILL.md'), 'utf8'), '# authoring one\n');
  assert.notEqual(reverted.head, edit.commit);
  // Advance the accepted release, then travel behind it.
  writeProduct(repo, 'modules/_core/demo/view.html', '<p>release two</p>\n');
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'release two']);
  const commit2 = release(factory, repo, '0.103.1');
  const advanced = new SystemLayer({ dataDir: data, factoryRoot: factory });
  advanced.setValidator(async (candidate: string) => {
    if (fs.readFileSync(path.join(candidate, 'modules', '_core', 'demo', 'view.html'), 'utf8').includes('BROKEN')) throw new Error('broken');
  });
  assert.equal((await advanced.prepareBoot()).state, 'pending');
  await advanced.requestUpdate();
  const merged = new SystemLayer({ dataDir: data, factoryRoot: factory });
  merged.setValidator(async (candidate: string) => {
    if (fs.readFileSync(path.join(candidate, 'modules', '_core', 'demo', 'view.html'), 'utf8').includes('BROKEN')) throw new Error('broken');
  });
  assert.equal((await merged.prepareBoot()).state, 'current');
  const layer2 = new SystemLayer({ dataDir: data, factoryRoot: factory });
  layer2.setValidator(async (candidate: string) => {
    if (fs.readFileSync(path.join(candidate, 'modules', '_core', 'demo', 'view.html'), 'utf8').includes('BROKEN')) throw new Error('broken');
  });
  const travelled = await layer2.timeTravelProduct(commit);
  assert.equal(travelled.preservedHead !== null, true);
  assert.equal(fs.readFileSync(path.join(data, 'system', 'modules', '_core', 'demo', 'view.html'), 'utf8'), '<p>release one</p>\n');
  const after = await layer2.status();
  assert.equal(after.state, 'pending');
  assert.equal(after.liveCommit, commit.slice(0, 8));
  await layer2.requestUpdate();
  const next = new SystemLayer({ dataDir: data, factoryRoot: factory });
  next.setValidator(async (candidate: string) => {
    if (fs.readFileSync(path.join(candidate, 'modules', '_core', 'demo', 'view.html'), 'utf8').includes('BROKEN')) throw new Error('broken');
  });
  const restored = await next.prepareBoot();
  assert.equal(restored.state, 'current');
  assert.equal(restored.liveCommit, commit2.slice(0, 8));
  assert.equal(restored.seededCommit, commit2.slice(0, 8));
});

test('one-shot migration preserves a live fork as product history and never rewrites private ancestry', async () => {
  const { data, repo: _repo, layer, factory } = fixture();
  const old = path.join(data, 'modules', '_core', 'demo');
  fs.mkdirSync(old, { recursive: true });
  fs.writeFileSync(path.join(old, 'module.yaml'), 'title: Demo\nview: view.html\n');
  fs.writeFileSync(path.join(old, 'view.html'), '<p>my live fork edit</p>\n');
  fs.writeFileSync(path.join(old, 'style.css'), '.one{}\n');
  fs.writeFileSync(path.join(old, '.forked.json'), '{"fromImage":"old"}\n');
  writeProduct(data, 'modules/brauk/keep/store.ts', 'export const keep = true;\n');
  writeProduct(data, 'sessions/s1.json', '{"messages":[]}\n');
  writeProduct(data, 'authoring/development/SKILL.md', '# stale writable-layer kit\n');
  git(data, ['init', '-q', '-b', 'main']);
  git(data, ['config', 'user.name', 'Brauk']);
  git(data, ['config', 'user.email', 'brauk@localhost']);
  git(data, ['add', '-A']);
  git(data, ['commit', '-q', '-m', 'private history before migration']);
  const oldHead = git(data, ['rev-parse', 'HEAD']);
  const validator = async (candidate: string) => {
    if (fs.readFileSync(path.join(candidate, 'modules', '_core', 'demo', 'view.html'), 'utf8').includes('BROKEN')) throw new Error('broken');
  };
  const migrated = await migrateLayered({ dataDir: data, factoryRoot: factory, validator });
  assert.equal(migrated.already, false);
  assert.deepEqual(migrated.migratedModules, ['demo']);
  assert.ok(migrated.productCommit);
  assert.equal(migrated.detachedPrivatePaths, 4);
  assert.equal(fs.readFileSync(path.join(data, 'system', 'modules', '_core', 'demo', 'view.html'), 'utf8'), '<p>my live fork edit</p>\n');
  assert.equal(fs.existsSync(old), false);
  assert.equal(fs.existsSync(path.join(data, 'modules', 'brauk', 'keep', 'store.ts')), true);
  assert.equal(fs.existsSync(path.join(data, 'sessions', 's1.json')), true);
  assert.equal(migrated.retiredLegacyKit, true);
  assert.equal(fs.existsSync(path.join(data, 'authoring')), false);
  assert.equal(git(data, ['ls-files', '--', 'authoring']), '', 'private index no longer tracks the retired kit');
  const excludes = fs.readFileSync(path.join(data, '.git', 'info', 'exclude'), 'utf8');
  assert.ok(excludes.includes('/system/') && excludes.includes('/.system-state/') && excludes.includes('/.module-cache/'));
  assert.equal(git(data, ['rev-parse', 'HEAD']), oldHead, 'no new private commit or rewritten ancestry');
  assert.equal(git(data, ['ls-files', '--', 'modules/_core']), '', 'private index no longer tracks product paths');
  writeProduct(data, 'modules/brauk/keep/store.ts', 'export const keep = "after";\n');
  git(data, ['add', '-A']);
  git(data, ['commit', '-q', '-m', 'private work after migration']);
  const travelled = await travelTo(data, oldHead, 'private');
  assert.equal(travelled.ok, true);
  assert.equal(fs.existsSync(old), false, 'private travel must never materialize legacy product source in L2');
  assert.equal(git(data, ['ls-files', '--', 'modules/_core']), '');
  assert.equal(fs.existsSync(path.join(data, 'modules', 'brauk', 'keep', 'store.ts')), true);
  assert.equal(git(path.join(data, 'system'), ['remote', 'get-url', 'origin']).startsWith('/'), true);
  assert.equal(git(path.join(data, 'system'), ['rev-list', '--count', 'refs/ca2/seeded..live']), '1');
  const again = await migrateLayered({ dataDir: data, factoryRoot: factory, validator });
  assert.equal(again.already, true);
  assert.equal(again.retiredLegacyKit, false);
  assert.equal((await layer.bootstrap()).state, 'current');
});

test('already-migrated volume can retire a recreated legacy private kit', async () => {
  const { data, factory, layer } = fixture();
  const first = await migrateLayered({ dataDir: data, factoryRoot: factory });
  assert.equal(first.already, false);
  // Simulate an older or manually restored L2 kit after the product checkout exists.
  writeProduct(data, 'authoring/skills-seed/old/SKILL.md', '# old seeded copy\n');
  fs.mkdirSync(path.join(data, 'modules', 'brauk'), { recursive: true });
  writeProduct(data, 'modules/brauk/keep/store.ts', 'export const keep = true;\n');
  git(data, ['init', '-q', '-b', 'main']);
  git(data, ['config', 'user.name', 'Brauk']);
  git(data, ['config', 'user.email', 'brauk@localhost']);
  git(data, ['add', '-A']);
  git(data, ['commit', '-q', '-m', 'private with legacy kit']);
  const second = await migrateLayered({ dataDir: data, factoryRoot: factory });
  assert.equal(second.already, true);
  assert.equal(second.retiredLegacyKit, true);
  assert.equal(fs.existsSync(path.join(data, 'authoring')), false);
  assert.equal(git(data, ['ls-files', '--', 'authoring']), '');
  assert.equal(fs.existsSync(path.join(data, 'modules', 'brauk', 'keep', 'store.ts')), true);
  assert.equal((await layer.bootstrap()).state, 'current');
});

test('product paths are allowlisted and private paths are never accepted', () => {
  assert.equal(normalizeProductPath('L1/modules/_core/agent/store.ts'), 'modules/_core/agent/store.ts');
  assert.equal(normalizeProductPath('starter/dashboard/layout.json'), 'starter/dashboard/layout.json');
  assert.equal(normalizeProductPath('root/AGENTS.md'), 'root/AGENTS.md');
  assert.equal(normalizeProductPath('modules/brauk/x/store.ts'), null);
  assert.equal(normalizeProductPath('../escape'), null);
  assert.equal(normalizeProductPath('root/profile.json'), null);
  assert.equal(normalizeProductPath('.service/auth.json'), null);
});

test('stopped bootstrap never leaves a half product tree', async () => {
  const { data, factory, repo, layer } = fixture();
  // Publish a release whose commit does not match the requested commit.
  const fake = git(repo, ['rev-parse', 'HEAD']) === layer.release!.commit ? '0'.repeat(40) : '1'.repeat(40);
  fs.writeFileSync(path.join(factory, 'product-release.json'), JSON.stringify({ version: 'bad', commit: fake }), 'utf8');
  const failed = await new SystemLayer({ dataDir: data, factoryRoot: factory }).bootstrap();
  assert.equal(failed.state, 'error');
  assert.equal(fs.existsSync(path.join(data, 'system')), false);
  assert.ok(fs.existsSync(path.join(data, '.system-state')), 'staging lives only in reserved state');
});

test('no product copy in L0: empty L1 reports not-installed until a host release is imported', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-notinstalled-'));
  const layer = new SystemLayer({ dataDir: data });
  const status = await layer.status();
  assert.equal(status.state, 'not-installed');
  assert.equal(status.available, false);
  assert.match(status.message ?? '', /import a release bundle/);
  const boot = await layer.bootstrap();
  assert.equal(boot.state, 'not-installed');
  assert.equal(fs.existsSync(path.join(data, 'system')), false);
  const prepared = await layer.prepareBoot();
  assert.equal(prepared.state, 'not-installed');
});

test('host import provisions L1, updates it, and installed release survives a start without L0', async () => {
  const { data, factory, repo } = fixture();
  const validator = async (candidate: string): Promise<void> => {
    if (fs.readFileSync(path.join(candidate, 'modules', '_core', 'demo', 'view.html'), 'utf8').includes('BROKEN')) throw new Error('broken');
  };
  const first = await importProduct({ dataDir: data, releaseRoot: factory, validator });
  assert.equal(first.state, 'current');
  assert.equal(first.version, '0.103.0');
  assert.ok(fs.existsSync(path.join(data, '.system-state', 'installed-release.json')));
  // A normal runtime start has no mounted release; it reads the installed record.
  const offline = new SystemLayer({ dataDir: data });
  const offlineStatus = await offline.prepareBoot();
  assert.equal(offlineStatus.state, 'current');
  assert.equal(offlineStatus.version, '0.103.0');
  // A newer host release imports and fast-forwards an unedited product.
  writeProduct(repo, 'modules/_core/demo/view.html', '<p>release two</p>\n');
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'release two']);
  const commit2 = release(factory, repo, '0.103.1');
  const second = await importProduct({ dataDir: data, releaseRoot: factory, validator });
  assert.equal(second.state, 'current');
  assert.equal(second.version, '0.103.1');
  assert.equal(second.liveCommit, commit2.slice(0, 8));
  const after = await new SystemLayer({ dataDir: data }).status();
  assert.equal(after.version, '0.103.1');
  assert.equal(after.state, 'current');
});

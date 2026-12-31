// The host promotion drill: take a CA exports product bundle (refs/heads/live
// plus refs/ca2/seeded), verify its base matches main, apply only product
// paths under habitat/, bump the Dockerfile version, and make one local commit.
import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const SCRIPT = path.resolve(__dirname, '..', '..', '..', 'drills', 'promote-product-export.sh');

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' } }).trim();
}

function write(root: string, rel: string, content: string): void {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

function initRepo(root: string): void {
  fs.mkdirSync(root, { recursive: true });
  git(root, ['init', '-q', '-b', 'main']);
  git(root, ['config', 'user.name', 'Promotion Test']);
  git(root, ['config', 'user.email', 'promotion@localhost']);
}

function writeProduct(root: string, view: string, kit: string): void {
  write(root, 'modules/_core/demo/module.yaml', 'title: Demo\nview: view.html\n');
  write(root, 'modules/_core/demo/view.html', view);
  write(root, 'authoring/development/SKILL.md', kit);
  write(root, 'starter/dashboard/layout.json', '{"version":2,"widgets":[],"shortcuts":[]}\n');
  write(root, 'root/AGENTS.md', '# product rail one\n');
}

function fixture(extraLocal?: string): { repo: string; bundle: string; mainHead: string } {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-promote-'));
  const repo = path.join(base, 'repo');
  initRepo(repo);
  writeProduct(path.join(repo, 'habitat'), '<p>release one</p>\n', '# authoring one\n');
  write(repo, 'habitat/Dockerfile', '# demo\nRUN echo "ca2-habitat 0.121.2" > /opt/ca/VERSION\n');
  write(repo, 'README.md', '# main source repository\n');
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'main baseline']);
  const mainHead = git(repo, ['rev-parse', 'HEAD']);

  const product = path.join(base, 'product');
  initRepo(product);
  writeProduct(product, '<p>release one</p>\n', '# authoring one\n');
  git(product, ['add', '-A']);
  git(product, ['commit', '-q', '-m', 'release one']);
  const seeded = git(product, ['rev-parse', 'HEAD']);
  writeProduct(product, '<p>local two</p>\n', '# local authoring\n');
  git(product, ['add', '-A']);
  git(product, ['commit', '-q', '-m', 'system: local demo edit']);
  if (extraLocal) {
    write(product, extraLocal, 'not product\n');
    git(product, ['add', '-A']);
    git(product, ['commit', '-q', '-m', 'system: local private path']);
  }
  git(product, ['update-ref', 'refs/ca2/seeded', seeded]);
  git(product, ['update-ref', 'refs/heads/live', git(product, ['rev-parse', 'HEAD'])]);
  const bundle = path.join(base, 'ca2-product.bundle');
  git(product, ['bundle', 'create', bundle, 'refs/heads/live', 'refs/ca2/seeded']);
  return { repo, bundle, mainHead };
}

test('promotion drill maps an L1 export under habitat/ and bumps the version', () => {
  const { repo, bundle, mainHead } = fixture();
  const out = execFileSync('bash', [SCRIPT, '--repo', repo, '--bundle', bundle, '--branch', 'iris/99-promote-test', '--version', '0.122.0'], {
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' },
  });
  assert.match(out, /promoted branch: iris\/99-promote-test/);
  assert.equal(git(repo, ['branch', '--show-current']), 'iris/99-promote-test');
  assert.equal(git(repo, ['rev-parse', 'main']), mainHead, 'main itself is untouched');
  assert.equal(fs.readFileSync(path.join(repo, 'habitat', 'modules', '_core', 'demo', 'view.html'), 'utf8'), '<p>local two</p>\n');
  assert.equal(fs.readFileSync(path.join(repo, 'habitat', 'authoring', 'development', 'SKILL.md'), 'utf8'), '# local authoring\n');
  assert.match(fs.readFileSync(path.join(repo, 'habitat', 'Dockerfile'), 'utf8'), /ca2-habitat 0\.122\.0/);
  const message = git(repo, ['log', '-1', '--format=%B']);
  assert.match(message, /system: local demo edit/);
  assert.match(message, /Version: 0\.121\.2 -> 0\.122\.0/);
  assert.equal(git(repo, ['status', '--porcelain']), '');
  assert.ok(!fs.existsSync(path.join(repo, 'modules')), 'no product files land at the repository root');
});

test('promotion drill refuses non-product paths and leaves no branch behind', () => {
  const { repo, bundle, mainHead } = fixture('private-canary.txt');
  const r = spawnSync('bash', [SCRIPT, '--repo', repo, '--bundle', bundle, '--branch', 'iris/99-bad-promote', '--version', '0.122.0'], {
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' },
  });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /non-product paths/);
  assert.equal(git(repo, ['rev-parse', 'main']), mainHead);
  assert.equal(git(repo, ['branch', '--show-current']), 'main');
  assert.equal(git(repo, ['branch', '--list', 'iris/99-bad-promote']), '');
});

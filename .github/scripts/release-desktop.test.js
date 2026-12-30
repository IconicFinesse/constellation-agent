const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const {
  CA2_SKIP_MESSAGE,
  classifyReleaseTag,
  prepareReleaseTag,
  resolveV1RootForRef,
  resolveV1RootOnDisk
} = require("./release-desktop");

function makeTempDir(t) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "release-desktop-test-"));
  t.after(() => fs.rmSync(tempDir, { force: true, recursive: true }));
  return tempDir;
}

function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function writeV1Tree(rootDir) {
  fs.mkdirSync(path.join(rootDir, "packaging", "scripts"), { recursive: true });
  fs.writeFileSync(path.join(rootDir, "package.json"), "{}\n", "utf8");
  fs.writeFileSync(
    path.join(rootDir, "packaging", "scripts", "release-version.js"),
    "module.exports = {};\n",
    "utf8"
  );
}

test("classifies v1 and v0.66 fork tags as supported desktop lines", () => {
  const v1 = classifyReleaseTag("v1.6.1");
  assert.equal(v1.supported, true);
  assert.equal(v1.kind, "v1");
  assert.equal(v1.parsed.semver, "1.6.1");

  const fork = classifyReleaseTag("v0.66-fork.7");
  assert.equal(fork.supported, true);
  assert.equal(fork.kind, "v0.66-fork");
  assert.equal(fork.parsed.semver, "0.66.7");
});

test("skips CA 2.0 tags explicitly instead of building v1 desktop assets", () => {
  for (const tag of ["v2.0-beta.3", "v2.0", "v3.1.0"]) {
    const classification = classifyReleaseTag(tag);
    assert.equal(classification.supported, false);
    assert.equal(classification.kind, "ca2");
    assert.match(classification.skipMessage, /CA 2\.0 desktop is not defined; no assets built\./u);
    assert.equal(CA2_SKIP_MESSAGE, "CA 2.0 desktop is not defined; no assets built.");
  }
});

test("rejects unrelated tags and shapes the prepare outputs", () => {
  assert.equal(classifyReleaseTag("v0.67.0").supported, false);
  assert.equal(classifyReleaseTag("not-a-release").kind, "unsupported");

  assert.deepEqual(
    {
      release_tag: prepareReleaseTag("v1.6.1").release_tag,
      build_version: prepareReleaseTag("v1.6.1").build_version,
      release_version: prepareReleaseTag("v1.6.1").release_version,
      release_name: prepareReleaseTag("v1.6.1").release_name,
      supported: prepareReleaseTag("v1.6.1").supported
    },
    {
      release_tag: "v1.6.1",
      build_version: "1.6.1",
      release_version: "1.6.1",
      release_name: "v1.6.1 — First Light",
      supported: "true"
    }
  );

  const ca2 = prepareReleaseTag("v2.0-beta.3");
  assert.equal(ca2.supported, "false");
  assert.equal(ca2.desktop_line, "ca2");
  assert.match(ca2.skip_message, /CA 2\.0 desktop is not defined/u);
});

test("resolves the application root on disk for both layouts", (t) => {
  const tempDir = makeTempDir(t);
  const oldRoot = path.join(tempDir, "old");
  const nestedRoot = path.join(tempDir, "nested");
  writeV1Tree(oldRoot);
  writeV1Tree(path.join(nestedRoot, "legacy", "v1"));

  assert.equal(resolveV1RootOnDisk(oldRoot), ".");
  assert.equal(resolveV1RootOnDisk(nestedRoot), "legacy/v1");
  assert.throws(() => resolveV1RootOnDisk(tempDir), /neither a nested legacy\/v1 app nor a pre-move root/u);
});

test("resolves the application root for historical pre-move and post-move refs", (t) => {
  const tempDir = makeTempDir(t);
  const repoRoot = path.join(tempDir, "repo");
  fs.mkdirSync(repoRoot, { recursive: true });
  git(repoRoot, ["init", "-b", "main"]);
  git(repoRoot, ["config", "user.name", "Release Desktop Test"]);
  git(repoRoot, ["config", "user.email", "release-desktop@example.com"]);

  writeV1Tree(repoRoot);
  git(repoRoot, ["add", "."]);
  git(repoRoot, ["commit", "-m", "pre-move v1 layout"]);
  const oldCommit = git(repoRoot, ["rev-parse", "HEAD"]);

  fs.rmSync(path.join(repoRoot, "package.json"), { force: true });
  fs.rmSync(path.join(repoRoot, "packaging"), { force: true, recursive: true });
  writeV1Tree(path.join(repoRoot, "legacy", "v1"));
  git(repoRoot, ["add", "-A"]);
  git(repoRoot, ["commit", "-m", "nested v1 layout"]);
  const newCommit = git(repoRoot, ["rev-parse", "HEAD"]);

  assert.equal(resolveV1RootForRef(oldCommit, repoRoot), ".");
  assert.equal(resolveV1RootForRef(newCommit, repoRoot), "legacy/v1");
  assert.throws(
    () => resolveV1RootForRef("0000000000000000000000000000000000000000", repoRoot),
    /contains neither a nested legacy\/v1 app nor a pre-move root/u
  );
});

test("workflow resolves V1_ROOT for every v1 build and publish path and scopes the newer-tag gate", () => {
  const workflowPath = path.join(__dirname, "..", "workflows", "release-desktop.yml");
  const workflow = fs.readFileSync(workflowPath, "utf8");

  assert.match(workflow, /name: Release Desktop \(v1\)/u);
  assert.match(workflow, /release-desktop\.js prepare/u);
  assert.match(workflow, /if ! node \.github\/scripts\/release-desktop\.js supports "\$candidate_tag"; then/u);
  assert.match(workflow, /release-desktop\.js resolve-ref "\$RELEASE_TAG"/u);
  assert.match(workflow, /node "\$V1_ROOT\/packaging\/scripts\/release-notes\.js"/u);
  assert.match(workflow, /v1_root: \$\{\{ steps\.release_layout\.outputs\.v1_root \}\}/u);

  assert.match(
    workflow,
    /\$\{\{ needs\.prepare\.outputs\.v1_root \}\}\/package-lock\.json/u
  );
  assert.match(
    workflow,
    /\$\{\{ needs\.prepare\.outputs\.v1_root \}\}\/packaging\/package-lock\.json/u
  );
  assert.equal(
    (workflow.match(/working-directory: \$\{\{ needs\.prepare\.outputs\.v1_root \}\}/gu) || []).length,
    3
  );
  assert.match(
    workflow,
    /path: \$\{\{ needs\.prepare\.outputs\.v1_root \}\}\/dist\/desktop\/\$\{\{ matrix\.platform_dir \}\}\//u
  );
  assert.match(
    workflow,
    /node "\$\{\{ needs\.prepare\.outputs\.v1_root \}\}\/packaging\/scripts\/release-metadata-merge\.js" release-assets/u
  );
  assert.match(
    workflow,
    /node "\$\{\{ needs\.prepare\.outputs\.v1_root \}\}\/packaging\/scripts\/release-assets-stage\.js" release-assets/u
  );
  assert.match(workflow, /run: node packaging\/scripts\/\$\{\{ matrix\.script \}\} --arch/u);
});

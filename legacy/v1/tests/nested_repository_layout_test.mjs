import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createGitClient } from "../server/lib/git/client_create.js";
import { resolveGitContext } from "../server/lib/git/shared.js";
import {
  ensureReleaseForRevision,
  resolveReleaseRoot
} from "../commands/lib/supervisor/git_releases.js";
import { startServeChild } from "../commands/lib/supervisor/child_process.js";
import { SpaceSupervisor } from "../commands/lib/supervisor/supervisor.js";
import { __test as superviseTest } from "../commands/supervise.js";

async function createTempDir(t) {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "space-nested-layout-"));
  t.after(() => fs.rm(tempDir, { force: true, recursive: true }));
  return tempDir;
}

function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

async function initRepository(directory) {
  await fs.mkdir(directory, { recursive: true });
  git(directory, ["init", "-b", "main"]);
  git(directory, ["config", "user.name", "Constellation Agent"]);
  git(directory, ["config", "user.email", "constellation-agent@example.com"]);
}

async function writeFixtureServer(rootDir) {
  await fs.writeFile(
    path.join(rootDir, "space"),
    [
      "const http = require('node:http');",
      "const server = http.createServer((request, response) => {",
      "  if (request.url === '/api/health') {",
      "    response.writeHead(200, { 'content-type': 'application/json' });",
      "    response.end('{\"ok\":true}');",
      "    return;",
      "  }",
      "  response.writeHead(404);",
      "  response.end('not found');",
      "});",
      "server.listen(0, '127.0.0.1', () => {",
      "  const address = server.address();",
      "  console.log(`space server listening at http://127.0.0.1:${address.port}`);",
      "});"
    ].join("\n") + "\n",
    "utf8"
  );
  await fs.writeFile(
    path.join(rootDir, "package.json"),
    `${JSON.stringify({ name: "nested-layout-fixture", private: true }, null, 2)}\n`,
    "utf8"
  );
}

test("resolveGitContext finds the enclosing checkout from a nested app root", async (t) => {
  const tempDir = await createTempDir(t);
  const checkoutRoot = path.join(tempDir, "checkout");
  const nestedRoot = path.join(checkoutRoot, "legacy", "v1");
  await initRepository(checkoutRoot);
  await fs.mkdir(nestedRoot, { recursive: true });
  await fs.writeFile(path.join(checkoutRoot, "README.md"), "checkout\n", "utf8");
  await fs.writeFile(path.join(nestedRoot, "space.js"), "// nested app\n", "utf8");
  git(checkoutRoot, ["add", "."]);
  git(checkoutRoot, ["commit", "-m", "nested fixture"]);

  const rootContext = await resolveGitContext(checkoutRoot);
  assert.deepEqual(rootContext, {
    dir: checkoutRoot,
    gitdir: path.join(checkoutRoot, ".git")
  });

  const nestedContext = await resolveGitContext(nestedRoot);
  assert.deepEqual(nestedContext, {
    dir: checkoutRoot,
    gitdir: path.join(checkoutRoot, ".git")
  });

  await assert.rejects(
    resolveGitContext(tempDir),
    /only available for source installs in a real Git checkout/u
  );
});

test("native and isomorphic update clients operate on the enclosing checkout from a nested app root", async (t) => {
  const tempDir = await createTempDir(t);
  const checkoutRoot = path.join(tempDir, "checkout");
  const nestedRoot = path.join(checkoutRoot, "legacy", "v1");
  const rootFile = path.join(checkoutRoot, "README.md");
  await initRepository(checkoutRoot);
  await fs.mkdir(nestedRoot, { recursive: true });
  await fs.writeFile(rootFile, "original\n", "utf8");
  await fs.writeFile(path.join(nestedRoot, "space.js"), "// nested app\n", "utf8");
  git(checkoutRoot, ["add", "."]);
  git(checkoutRoot, ["commit", "-m", "nested fixture"]);
  const expectedCommit = git(checkoutRoot, ["rev-parse", "HEAD"]);

  const nativeClient = await createGitClient({
    projectRoot: nestedRoot,
    env: { GIT_BACKEND: "native" }
  });
  assert.equal(nativeClient.name, "native");
  assert.equal(await nativeClient.readHeadCommit(), expectedCommit);

  const isomorphicClient = await createGitClient({
    projectRoot: nestedRoot,
    runtimeParams: {
      get(name, fallback) {
        return name === "GIT_BACKEND" ? "isomorphic" : fallback;
      }
    }
  });
  assert.equal(isomorphicClient.name, "isomorphic");
  assert.equal(await isomorphicClient.readHeadCommit(), expectedCommit);

  await fs.writeFile(rootFile, "dirty outside app root\n", "utf8");

  await assert.rejects(
    nativeClient.ensureCleanTrackedFiles(),
    /tracked files have unstaged changes/u
  );
  await assert.rejects(
    isomorphicClient.ensureCleanTrackedFiles(),
    /tracked files have unstaged changes/u
  );
});

test("supervisor stages old and nested release layouts and launches the nested app", async (t) => {
  const tempDir = await createTempDir(t);
  const sourceRepo = path.join(tempDir, "source");
  const releasesDir = path.join(tempDir, "releases");
  const npmLog = path.join(tempDir, "npm-cwd.log");
  const npmBin = path.join(tempDir, "bin");
  await initRepository(sourceRepo);
  await fs.mkdir(npmBin, { recursive: true });
  const fakeNpm = path.join(npmBin, "npm");
  await fs.writeFile(
    fakeNpm,
    "#!/bin/sh\nprintf '%s\\n' \"$PWD\" > \"$RELEASE_NPM_CWD_LOG\"\n",
    "utf8"
  );
  await fs.chmod(fakeNpm, 0o755);

  await writeFixtureServer(sourceRepo);
  git(sourceRepo, ["add", "."]);
  git(sourceRepo, ["commit", "-m", "old root layout"]);
  const oldRevision = git(sourceRepo, ["rev-parse", "HEAD"]);

  const nestedSource = path.join(sourceRepo, "legacy", "v1");
  await fs.mkdir(nestedSource, { recursive: true });
  git(sourceRepo, ["mv", "space", "legacy/v1/space"]);
  git(sourceRepo, ["mv", "package.json", "legacy/v1/package.json"]);
  git(sourceRepo, ["commit", "-m", "nested archived layout"]);
  const nestedRevision = git(sourceRepo, ["rev-parse", "HEAD"]);

  const env = {
    ...process.env,
    PATH: `${npmBin}:${process.env.PATH || ""}`,
    RELEASE_NPM_CWD_LOG: npmLog
  };

  assert.equal(
    await resolveReleaseRoot(sourceRepo),
    path.join(sourceRepo, "legacy", "v1")
  );

  const oldRelease = await ensureReleaseForRevision({
    branchName: "main",
    env,
    releasesDir,
    remoteUrl: sourceRepo,
    revision: oldRevision
  });
  assert.equal(oldRelease.rootDir, path.join(releasesDir, oldRevision.slice(0, 12)));
  assert.match(
    (await fs.readFile(npmLog, "utf8")).trim(),
    new RegExp(
      `${releasesDir.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}/\\.tmp-${oldRevision.slice(0, 12)}-`
    )
  );

  const nestedRelease = await ensureReleaseForRevision({
    branchName: "main",
    env,
    releasesDir,
    remoteUrl: sourceRepo,
    revision: nestedRevision
  });
  assert.equal(
    nestedRelease.rootDir,
    path.join(releasesDir, nestedRevision.slice(0, 12), "legacy", "v1")
  );
  assert.match(
    (await fs.readFile(npmLog, "utf8")).trim(),
    new RegExp(
      `${releasesDir.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}/\\.tmp-${nestedRevision.slice(0, 12)}-[^/]+/legacy/v1$`
    )
  );

  await fs.rm(npmLog, { force: true });
  const cachedRelease = await ensureReleaseForRevision({
    branchName: "main",
    env,
    releasesDir,
    remoteUrl: sourceRepo,
    revision: nestedRevision
  });
  assert.equal(cachedRelease.rootDir, nestedRelease.rootDir);
  await assert.rejects(fs.access(npmLog));
  await fs.access(path.join(nestedSource, "space"));

  const child = await startServeChild({
    env,
    label: "nested-fixture",
    rootDir: cachedRelease.rootDir,
    serveArgs: [],
    startupTimeoutMs: 5_000
  });

  try {
    const healthResponse = await fetch(new URL("/api/health", child.url));
    assert.equal(healthResponse.status, 200);
  } finally {
    await child.stop({ graceMs: 1_000 });
  }
});

test("supervisor without auto-update keeps the nested source app root", async (t) => {
  const tempDir = await createTempDir(t);
  const nestedRoot = path.join(tempDir, "legacy", "v1");
  await fs.mkdir(nestedRoot, { recursive: true });
  const source = await superviseTest.resolveSupervisorSource(
    {
      autoUpdateIntervalMs: 0,
      branchName: "",
      remoteUrl: "",
      runtimeArgs: []
    },
    nestedRoot
  );
  assert.deepEqual(source, {
    branchName: "local",
    currentRevision: "local",
    remoteUrl: ""
  });

  const supervisor = new SpaceSupervisor({
    autoUpdateIntervalMs: 0,
    branchName: source.branchName,
    childEnv: {},
    drainIdleMs: 1_000,
    drainTimeoutMs: 1_000,
    projectRoot: nestedRoot,
    publicHost: "127.0.0.1",
    publicPort: 0,
    releasesDir: path.join(tempDir, "releases"),
    remoteUrl: "",
    restartBackoffMs: 1_000,
    serveArgs: [],
    sourceRevision: source.currentRevision,
    startupTimeoutMs: 1_000
  });
  assert.equal(supervisor.isAutoUpdateEnabled(), false);
  assert.equal(supervisor.buildSourceTarget().rootDir, nestedRoot);
});

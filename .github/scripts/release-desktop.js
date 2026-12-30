#!/usr/bin/env node

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const {
  parseReleaseVersion
} = require("../../legacy/v1/packaging/scripts/release-version");

const CA2_SKIP_MESSAGE = "CA 2.0 desktop is not defined; no assets built.";

function classifyReleaseTag(value) {
  const parsed = parseReleaseVersion(value);
  if (!parsed) {
    return {
      supported: false,
      kind: "unsupported",
      parsed: null,
      skipMessage: `Unsupported desktop release tag ${String(value || "").trim() || "<empty>"}: expected a v1 release or v0.66-fork release.`
    };
  }

  if (parsed.major >= 2) {
    return {
      supported: false,
      kind: "ca2",
      parsed,
      skipMessage: `Skipping Release Desktop for ${parsed.releaseTag}: ${CA2_SKIP_MESSAGE}`
    };
  }

  if (parsed.major === 1) {
    return {
      supported: true,
      kind: "v1",
      parsed,
      skipMessage: ""
    };
  }

  if (parsed.major === 0 && parsed.minor === 66 && parsed.forkOrdinal !== undefined) {
    return {
      supported: true,
      kind: "v0.66-fork",
      parsed,
      skipMessage: ""
    };
  }

  return {
    supported: false,
    kind: "unsupported",
    parsed,
    skipMessage: `Unsupported desktop release tag ${parsed.releaseTag}: expected a v1 release or v0.66-fork release.`
  };
}

function prepareReleaseTag(value) {
  const classification = classifyReleaseTag(value);
  if (!classification.parsed) {
    return {
      release_tag: "",
      build_version: "",
      release_version: "",
      release_name: "",
      desktop_line: classification.kind,
      supported: "false",
      skip_message: classification.skipMessage
    };
  }

  return {
    release_tag: classification.parsed.releaseTag,
    build_version: classification.parsed.semver,
    release_version: classification.parsed.releaseVersion,
    release_name: classification.parsed.releaseName,
    desktop_line: classification.kind,
    supported: classification.supported ? "true" : "false",
    skip_message: classification.skipMessage
  };
}

function gitSucceeds(repoRoot, args) {
  try {
    execFileSync("git", args, {
      cwd: repoRoot,
      stdio: "ignore"
    });
    return true;
  } catch (_error) {
    return false;
  }
}

function treeHasV1App(repoRoot, revision, prefix) {
  const packagePath = prefix ? `${prefix}/package.json` : "package.json";
  const scriptPath = prefix
    ? `${prefix}/packaging/scripts/release-version.js`
    : "packaging/scripts/release-version.js";

  return (
    gitSucceeds(repoRoot, ["cat-file", "-e", `${revision}:${packagePath}`]) &&
    gitSucceeds(repoRoot, ["cat-file", "-e", `${revision}:${scriptPath}`])
  );
}

function resolveV1RootForRef(revision, repoRoot = process.cwd()) {
  if (treeHasV1App(repoRoot, revision, "legacy/v1")) {
    return "legacy/v1";
  }

  if (treeHasV1App(repoRoot, revision, "")) {
    return ".";
  }

  throw new Error(`Revision ${revision} contains neither a nested legacy/v1 app nor a pre-move root v1 app.`);
}

function resolveV1RootOnDisk(repoRoot = process.cwd()) {
  const rootDir = path.resolve(repoRoot);
  const nestedRoot = path.join(rootDir, "legacy", "v1");

  if (
    fs.existsSync(path.join(nestedRoot, "package.json")) &&
    fs.existsSync(path.join(nestedRoot, "packaging", "scripts", "release-version.js"))
  ) {
    return "legacy/v1";
  }

  if (
    fs.existsSync(path.join(rootDir, "package.json")) &&
    fs.existsSync(path.join(rootDir, "packaging", "scripts", "release-version.js"))
  ) {
    return ".";
  }

  throw new Error(`${rootDir} contains neither a nested legacy/v1 app nor a pre-move root v1 app.`);
}

function runCli(argv) {
  const [command, value = ""] = argv;

  if (command === "prepare") {
    process.stdout.write(`${JSON.stringify(prepareReleaseTag(value))}\n`);
    return;
  }

  if (command === "supports") {
    process.exitCode = classifyReleaseTag(value).supported ? 0 : 1;
    return;
  }

  if (command === "classify") {
    const classification = classifyReleaseTag(value);
    process.stdout.write(
      `${JSON.stringify({
        supported: classification.supported,
        kind: classification.kind,
        skip_message: classification.skipMessage
      })}\n`
    );
    return;
  }

  if (command === "resolve-ref") {
    process.stdout.write(`${resolveV1RootForRef(value || "HEAD", process.cwd())}\n`);
    return;
  }

  if (command === "resolve-root") {
    process.stdout.write(`${resolveV1RootOnDisk(value || process.cwd())}\n`);
    return;
  }

  throw new Error(
    "Usage: release-desktop.js <prepare|supports|classify|resolve-ref|resolve-root> [value]"
  );
}

if (require.main === module) {
  try {
    runCli(process.argv.slice(2));
  } catch (error) {
    console.error(error.message || error);
    process.exitCode = 1;
  }
}

module.exports = {
  CA2_SKIP_MESSAGE,
  classifyReleaseTag,
  prepareReleaseTag,
  resolveV1RootForRef,
  resolveV1RootOnDisk,
  treeHasV1App
};

#!/usr/bin/env node

const assert = require("node:assert/strict");
const test = require("node:test");

const { normalizeBuildVersion, parseReleaseVersion } = require("./release-version");

test("parses a beta tag into a semver prerelease", () => {
  const parsed = parseReleaseVersion("v2.0-beta.2");

  assert.equal(parsed.releaseTag, "v2.0-beta.2");
  assert.equal(parsed.betaOrdinal, 2);
  assert.equal(parsed.major, 2);
  assert.equal(parsed.minor, 0);
  assert.equal(parsed.patch, 0);
  assert.equal(parsed.releaseVersion, "2.0.0-beta.2");
  assert.equal(parsed.semver, "2.0.0-beta.2");
});

test("beta mapping keeps semver prerelease precedence", () => {
  // The mapping is what guarantees ordering: under semver precedence a
  // prerelease sorts before its release and numeric prerelease identifiers
  // compare numerically, so 2.0.0-beta.1 < 2.0.0-beta.2 < 2.0.0 for any
  // semver-aware updater. (Plain string comparison does not reflect this.)
  assert.equal(parseReleaseVersion("v2.0-beta.1").semver, "2.0.0-beta.1");
  assert.equal(parseReleaseVersion("v2.0-beta.2").semver, "2.0.0-beta.2");
  assert.equal(parseReleaseVersion("v2.0").semver, "2.0.0");
});

test("normalizeBuildVersion keeps the beta prerelease", () => {
  assert.equal(normalizeBuildVersion("v2.0-beta.2"), "2.0.0-beta.2");
});

test("existing tag shapes still parse as before", () => {
  assert.equal(parseReleaseVersion("v1.6.1").semver, "1.6.1");
  assert.equal(parseReleaseVersion("v1.6").semver, "1.6.0");
  assert.equal(parseReleaseVersion("v0.66-fork.7").semver, "0.66.7");
  assert.equal(parseReleaseVersion("refs/tags/v2.0-beta.2").semver, "2.0.0-beta.2");
});

test("unparseable values still return null", () => {
  assert.equal(parseReleaseVersion("v2.0-beta"), null);
  assert.equal(parseReleaseVersion("v2.0-alpha.1"), null);
  assert.equal(parseReleaseVersion("not-a-version"), null);
});

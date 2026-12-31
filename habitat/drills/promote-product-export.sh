#!/bin/bash
# Host-side promotion of a CA product export bundle into a local PR branch.
# The bundle comes from CA Admin -> System -> Export product bundle and carries
# refs/heads/live plus refs/ca2/seeded. This script applies only product paths
# under habitat/ on a new branch from main, bumps the Dockerfile version, and
# makes one local commit. It never pushes, merges, builds, or deploys.
#
# Usage:
#   habitat/drills/promote-product-export.sh --bundle /path/ca2-product.bundle \
#     --branch iris/NN-<slug> --version <next> [--subject "what lands"]
#     [--repo /path/to/constellation-agent]
set -euo pipefail

BUNDLE=""
BRANCH=""
VERSION=""
SUBJECT=""
REPO=""
while [ $# -gt 0 ]; do
  case "$1" in
    --bundle) BUNDLE="${2:?--bundle needs a file}"; shift 2 ;;
    --branch) BRANCH="${2:?--branch needs a name}"; shift 2 ;;
    --version) VERSION="${2:?--version needs a version}"; shift 2 ;;
    --subject) SUBJECT="${2:?--subject needs text}"; shift 2 ;;
    --repo) REPO="${2:?--repo needs a path}"; shift 2 ;;
    -h|--help) sed -n '2,14p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

[ -n "$BUNDLE" ] || { echo "--bundle is required" >&2; exit 2; }
[ -n "$BRANCH" ] || { echo "--branch is required" >&2; exit 2; }
[ -n "$VERSION" ] || { echo "--version is required" >&2; exit 2; }
test -s "$BUNDLE" || { echo "bundle not found or empty: $BUNDLE" >&2; exit 1; }
BUNDLE="$(cd "$(dirname "$BUNDLE")" && pwd)/$(basename "$BUNDLE")"

if [ -z "$REPO" ]; then
  REPO="$(git rev-parse --show-toplevel 2>/dev/null || true)"
fi
[ -n "$REPO" ] || { echo "not inside a git clone; pass --repo" >&2; exit 1; }
REPO="$(cd "$REPO" && pwd)"
git -C "$REPO" check-ref-format --branch "$BRANCH" >/dev/null 2>&1 || { echo "invalid branch name: $BRANCH" >&2; exit 2; }
[ "$BRANCH" != "main" ] || { echo "refusing to promote directly onto main" >&2; exit 2; }

CURRENT_BRANCH="$(git -C "$REPO" branch --show-current)"
[ -n "$CURRENT_BRANCH" ] || { echo "repo is in detached HEAD; check out a branch first" >&2; exit 1; }
[ -z "$(git -C "$REPO" status --porcelain)" ] || { echo "repo has uncommitted changes: $REPO" >&2; exit 1; }
git -C "$REPO" show-ref --verify --quiet refs/heads/main || { echo "repo has no local main branch: $REPO" >&2; exit 1; }
if git -C "$REPO" show-ref --verify --quiet "refs/heads/$BRANCH"; then
  echo "branch already exists locally: $BRANCH" >&2
  exit 1
fi

DOCKERFILE="$REPO/habitat/Dockerfile"
test -f "$DOCKERFILE" || { echo "not a Constellation Agent clone (no habitat/Dockerfile): $REPO" >&2; exit 1; }
CURRENT_VERSION="$(sed -n 's/^RUN echo "ca2-habitat \([^"]*\)" > \/opt\/ca\/VERSION.*/\1/p' "$DOCKERFILE")"
[ -n "$CURRENT_VERSION" ] || { echo "cannot read ca2-habitat version from $DOCKERFILE" >&2; exit 1; }
[ "$VERSION" != "$CURRENT_VERSION" ] || { echo "version $VERSION equals the current Dockerfile version" >&2; exit 1; }
if [ "$(printf '%s\n%s\n' "$CURRENT_VERSION" "$VERSION" | sort -V | tail -1)" != "$VERSION" ]; then
  echo "version $VERSION is not newer than the current Dockerfile version $CURRENT_VERSION" >&2
  exit 1
fi

TMP_LIVE="refs/ca2/promote/live"
TMP_SEEDED="refs/ca2/promote/seeded"
CREATED_BRANCH=0
MSG_FILE=""
cleanup() {
  rc=$?
  if [ "$rc" -ne 0 ] && [ "$CREATED_BRANCH" = 1 ]; then
    git -C "$REPO" reset --hard -q >/dev/null 2>&1 || true
    git -C "$REPO" switch -q "$CURRENT_BRANCH" >/dev/null 2>&1 || true
    git -C "$REPO" branch -D "$BRANCH" >/dev/null 2>&1 || true
  fi
  [ -z "$MSG_FILE" ] || rm -f "$MSG_FILE"
  git -C "$REPO" update-ref -d "$TMP_LIVE" >/dev/null 2>&1 || true
  git -C "$REPO" update-ref -d "$TMP_SEEDED" >/dev/null 2>&1 || true
  exit "$rc"
}
trap cleanup EXIT

if ! git -C "$REPO" fetch --no-tags --force "$BUNDLE" \
  "refs/heads/live:$TMP_LIVE" "refs/ca2/seeded:$TMP_SEEDED" >/dev/null 2>&1; then
  echo "bundle lacks refs/heads/live or refs/ca2/seeded; export again from CA 0.122.0 or newer" >&2
  exit 1
fi
LIVE="$(git -C "$REPO" rev-parse --verify "$TMP_LIVE^{commit}")"
BASE="$(git -C "$REPO" rev-parse --verify "$TMP_SEEDED^{commit}")"
if [ "$LIVE" = "$BASE" ]; then
  echo "export has no local product changes (live equals seeded $BASE)" >&2
  exit 1
fi
git -C "$REPO" merge-base --is-ancestor "$BASE" "$LIVE" || {
  echo "export live $LIVE does not descend from seeded $BASE; export is inconsistent" >&2
  exit 1
}

for tree in modules/_core authoring starter root; do
  main_tree="$(git -C "$REPO" rev-parse --verify "refs/heads/main:habitat/$tree")"
  export_tree="$(git -C "$REPO" rev-parse --verify "$BASE:$tree")"
  if [ "$main_tree" != "$export_tree" ]; then
    echo "export base does not match main's habitat/$tree tree; update main or the local CA release before promoting" >&2
    exit 1
  fi
done

BAD="$(git -C "$REPO" log --format= --name-only "$BASE..$LIVE" | awk 'NF' | sort -u | while IFS= read -r p; do
  case "$p" in
    modules/_core/*|authoring/*|starter/*|root/AGENTS.md) ;;
    *) echo "$p"; break ;;
  esac
done)"
if [ -n "$BAD" ]; then
  echo "export contains non-product paths; refusing: $BAD" >&2
  exit 1
fi
if git -C "$REPO" diff --quiet "$BASE" "$LIVE" -- modules/_core authoring starter root; then
  echo "export has commits but no product file changes" >&2
  exit 1
fi

git -C "$REPO" switch -q -c "$BRANCH" main
CREATED_BRANCH=1
if ! git -C "$REPO" diff --binary "$BASE" "$LIVE" -- modules/_core authoring starter root | git -C "$REPO" apply --index --directory=habitat; then
  echo "failed to apply the export diff under habitat/" >&2
  exit 1
fi

sed -i "s|^RUN echo \"ca2-habitat [^\"]*\" > /opt/ca/VERSION|RUN echo \"ca2-habitat $VERSION\" > /opt/ca/VERSION|" "$DOCKERFILE"
git -C "$REPO" add habitat/Dockerfile

MSG_FILE="$(mktemp)"
{
  printf '%s\n\n' "${SUBJECT:-CA product promotion (${VERSION})}"
  printf 'Promoted from a CA L1 export (base %s -> live %s).\n\n' "${BASE:0:8}" "${LIVE:0:8}"
  printf 'Local commits included:\n'
  git -C "$REPO" log --reverse --no-merges --format='- %h %s' "$BASE..$LIVE"
  printf '\nVersion: %s -> %s\n' "$CURRENT_VERSION" "$VERSION"
} > "$MSG_FILE"
git -C "$REPO" commit -q -F "$MSG_FILE"
NEW_HEAD="$(git -C "$REPO" rev-parse HEAD)"
CHANGED_FILES="$(git -C "$REPO" diff --name-only main..HEAD | wc -l | tr -d ' ')"

echo "promoted branch: $BRANCH"
echo "  repo: $REPO"
echo "  commit: $NEW_HEAD"
echo "  version: $CURRENT_VERSION -> $VERSION"
echo "  base: $BASE"
echo "  live export: $LIVE"
echo "  changed files: $CHANGED_FILES"
echo "next: run backend tests + window build, add the build-record entry to habitat/AGENTS.md, commit, push, and open the PR"

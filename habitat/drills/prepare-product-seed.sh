#!/bin/bash
# Prepare the immutable factory seed consumed by the CA 2.0 image.
# Run from a clean source commit before building or syncing a deploy tree:
#   habitat/drills/prepare-product-seed.sh
#   habitat/drills/prepare-product-seed.sh --deploy /srv/stacks/constellation-agent-2
# Produces <deploy>/.product-seed/{product.bundle,product-release.json,modules,authoring,starter,root}.
# The bundle retains real repository history (not an orphan/subtree rewrite).
set -euo pipefail

SOURCE_HABITAT="$(cd "$(dirname "$0")/.." && pwd)"
DEPLOY="$SOURCE_HABITAT"
SOURCE_REPO="$(git -C "$SOURCE_HABITAT" rev-parse --show-toplevel)"
RELEASE_TAG=""

while [ $# -gt 0 ]; do
  case "$1" in
    --deploy) DEPLOY="${2:?--deploy needs a habitat directory}"; shift 2 ;;
    --source) SOURCE_REPO="${2:?--source needs a git work tree}"; shift 2 ;;
    --release-tag) RELEASE_TAG="${2:?--release-tag needs a tag}"; shift 2 ;;
    -h|--help) sed -n '2,8p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

SOURCE_REPO="$(cd "$SOURCE_REPO" && git rev-parse --show-toplevel)"
DEPLOY="$(cd "$DEPLOY" && pwd)"
SOURCE_HABITAT="$SOURCE_REPO/habitat"
TREES=(modules/_core authoring starter root)
COMMIT="$(git -C "$SOURCE_REPO" rev-parse --verify HEAD^{commit})"
VERSION="$(sed -n 's/^RUN echo "ca2-habitat \([^"]*\)" > \/opt\/ca\/VERSION.*/\1/p' "$DEPLOY/Dockerfile")"
[ -n "$VERSION" ] || { echo "prepare-product-seed: cannot read ca2-habitat version from $DEPLOY/Dockerfile" >&2; exit 1; }

# The factory is built from the commit, never from untracked working files.
STAGE=""
VERIFY=""
cleanup() { [ -z "$VERIFY" ] || rm -rf "$VERIFY"; [ -z "$STAGE" ] || rm -rf "$STAGE"; }
trap cleanup EXIT
if [ "$DEPLOY" = "$SOURCE_HABITAT" ]; then
  if [ -n "$(git -C "$SOURCE_REPO" status --porcelain -- habitat/backend habitat/window habitat/modules habitat/authoring habitat/starter habitat/root habitat/Dockerfile habitat/compose.yaml habitat/runner habitat/browser habitat/sandbox)" ]; then
    echo "prepare-product-seed: commit source changes before preparing a factory seed (the bundle is built from HEAD)" >&2
    exit 1
  fi
else
  VERIFY="$(mktemp -d "$DEPLOY/.seed-verify.XXXXXX")"
  git -C "$SOURCE_REPO" archive "$COMMIT" habitat | tar -x -C "$VERIFY"
  for rel in Dockerfile compose.yaml backend window modules authoring starter root runner browser sandbox drills; do
    [ -e "$VERIFY/habitat/$rel" ] || continue
    if [ -e "$DEPLOY/$rel" ]; then
      if ! diff -qr --exclude=node_modules --exclude=dist --exclude=dist-test --exclude=.product-seed --exclude=.env --exclude=canary.sha256 "$VERIFY/habitat/$rel" "$DEPLOY/$rel" >"$VERIFY/diff"; then
        cat "$VERIFY/diff" >&2
        echo "prepare-product-seed: deploy tree $DEPLOY differs from source commit $COMMIT" >&2
        exit 1
      fi
    fi
  done
  rm -rf "$VERIFY"; VERIFY=""
fi

SEED="$DEPLOY/.product-seed"
STAGE="$DEPLOY/.product-seed.new.$$"
rm -rf "$STAGE"
mkdir -p "$STAGE/factory"
# The source repo keeps the product under habitat/. The factory bundle
# carries the same commit history filtered so the four product trees sit
# at the repository root (L1 checkout paths), with stable parentage for
# future release merges. Rewriting only paths is deterministic, so two
# builds of one source commit produce the same product commit.
HEAD_COMMIT="$(git -C "$SOURCE_REPO" rev-parse --verify HEAD^{commit})"
if [ "$HEAD_COMMIT" != "$COMMIT" ]; then
  echo "prepare-product-seed: source HEAD $HEAD_COMMIT is not the seed commit $COMMIT; check out the exact commit first" >&2
  exit 1
fi
WORK="$STAGE/product-repo"
git clone -q --bare --no-local "$SOURCE_REPO" "$WORK"
FILTER_BRANCH_SQUELCH_WARNING=1 git -C "$WORK" filter-branch -f --index-filter '
  git read-tree --empty
  git ls-tree -r "$GIT_COMMIT" habitat/modules/_core habitat/authoring habitat/starter habitat/root \
    | sed "s#\thabitat/#\t#" | git update-index --index-info
' --tag-name-filter cat -- --all >/dev/null 2>&1
PRODUCT_COMMIT="$(git -C "$WORK" rev-parse HEAD^{commit})"
git -C "$WORK" bundle create "$STAGE/product.bundle" HEAD
rm -rf "$WORK"
for tree in "${TREES[@]}"; do
  git -C "$SOURCE_REPO" archive "$COMMIT" "habitat/$tree" | tar -x -C "$STAGE/factory"
done
mv "$STAGE/factory/habitat/modules" "$STAGE/modules"
mv "$STAGE/factory/habitat/authoring" "$STAGE/authoring"
mv "$STAGE/factory/habitat/starter" "$STAGE/starter"
mv "$STAGE/factory/habitat/root" "$STAGE/root"
rm -rf "$STAGE/factory"
tree_digest() { (cd "$1" && find . -type f -print0 | sort -z | xargs -0 sha256sum); }
for tree in "${TREES[@]}"; do
  [ -e "$STAGE/$tree" ] || { echo "prepare-product-seed: source commit has no $tree tree" >&2; exit 1; }
  if [ -e "$SOURCE_HABITAT/$tree" ] && [ "$(tree_digest "$SOURCE_HABITAT/$tree")" != "$(tree_digest "$STAGE/$tree")" ]; then
    echo "prepare-product-seed: factory tree $tree differs from source work tree" >&2
    exit 1
  fi
done
BUNDLE_SHA="$(sha256sum "$STAGE/product.bundle" | awk '{print $1}')"
node - "$STAGE/product-release.json" "$VERSION" "$PRODUCT_COMMIT" "$BUNDLE_SHA" "$RELEASE_TAG" "$COMMIT" <<'NODE'
const fs = require('fs');
const [out, version, commit, bundleSha256, tag, sourceCommit] = process.argv.slice(2);
const release = { version, commit, sourceCommit, bundleSha256, ...(tag ? { releaseTag: tag } : {}) };
fs.writeFileSync(out, JSON.stringify(release, null, 2) + '\n');
NODE
mkdir -p "$SEED"
mkdir -p "$SEED/modules"
rm -rf "$SEED/modules/_core" "$SEED/authoring" "$SEED/starter" "$SEED/root"
mv "$STAGE/product.bundle" "$SEED/product.bundle"
mv "$STAGE/product-release.json" "$SEED/product-release.json"
for tree in "${TREES[@]}"; do mv "$STAGE/$tree" "$SEED/$tree"; done
rmdir "$STAGE/factory" "$STAGE" 2>/dev/null || rm -rf "$STAGE"
STAGE=""
trap - EXIT
echo "prepared factory seed: version=$VERSION product_commit=$PRODUCT_COMMIT source_commit=$COMMIT bundle_sha256=$BUNDLE_SHA output=$SEED"

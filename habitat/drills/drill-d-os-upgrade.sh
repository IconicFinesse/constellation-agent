#!/bin/bash
# Drill D — pre-OS Desktop layout v1 -> v2 and Space YAML v1 -> v2 upgrade
# plus rollback. Scratch-only: copies fixtures into a mktemp L2 tree, runs
# the compiled backend migration on those copies, restores the pre-upgrade
# backup copies, and re-migrates. Never touches live L2 (/l1) or the network.
set -euo pipefail

HABITAT="$(cd "$(dirname "$0")/.." && pwd)"
FIXTURES="$HABITAT/drills/fixtures/os-upgrade"
DRILL="$HABITAT/drills/drill-d-os-upgrade.mjs"

if [[ ! -f "$HABITAT/backend/dist/dashboard.js" && ! -f "$HABITAT/backend/dist/src/dashboard.js" ]]; then
  echo "Compiled backend dist not found under $HABITAT/backend/dist (or dist/src)." >&2
  echo "Build first: (cd $HABITAT/backend && npm run build)" >&2
  exit 1
fi
if [[ ! -f "$HABITAT/backend/dist/spaces.js" && ! -f "$HABITAT/backend/dist/src/spaces.js" ]]; then
  echo "Compiled backend dist/spaces.js not found; build the backend first." >&2
  exit 1
fi

SCRATCH="$(mktemp -d "${TMPDIR:-/tmp}/ca2-drill-d-os-upgrade-XXXXXX")"
trap 'rm -rf "$SCRATCH"' EXIT

seed_tree() {
  local dest="$1"
  rm -rf "$dest"
  mkdir -p "$dest/dashboard" "$dest/spaces" "$dest/future-desktop/dashboard" "$dest/future-space/spaces"
  cp "$FIXTURES/desktop/layout-v1.json" "$dest/dashboard/layout.json"
  cp -R "$FIXTURES/spaces/legacy-lab" "$dest/spaces/legacy-lab"
  cp "$FIXTURES/desktop/layout-future.json" "$dest/future-desktop/dashboard/layout.json"
  cp -R "$FIXTURES/spaces/future-lab" "$dest/future-space/spaces/future-lab"
}

echo "== seed scratch backup + live L2 copies ($SCRATCH) =="
seed_tree "$SCRATCH/backup"
seed_tree "$SCRATCH/l2"
echo "PASS fixtures copied to pre-upgrade backup and live scratch copies (3 Desktop placements, 3 Space surfaces)"

echo "== upgrade Desktop v1 -> v2 and Space v1 -> v2 on scratch copies =="
HABITAT_DIR="$HABITAT" \
L2_DIR="$SCRATCH/l2" \
BACKUP_DIR="$SCRATCH/backup" \
SNAPSHOT_FILE="$SCRATCH/migrated.json" \
node "$DRILL" upgrade

echo "== rollback: restore pre-upgrade backup copies over live scratch L2 =="
rm -rf "$SCRATCH/l2"
mkdir -p "$SCRATCH/l2"
cp -a "$SCRATCH/backup/." "$SCRATCH/l2/"

echo "== re-migrate restored copies and compare =="
HABITAT_DIR="$HABITAT" \
L2_DIR="$SCRATCH/l2" \
BACKUP_DIR="$SCRATCH/backup" \
SNAPSHOT_FILE="$SCRATCH/migrated.json" \
node "$DRILL" rollback

echo "PASS drill-d-os-upgrade complete (scratch-only; live L2 and network untouched)"

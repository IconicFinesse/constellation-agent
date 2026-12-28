#!/bin/bash
# CA 2.0 automated backup (D-5-4, approved 2026-12-16): snapshot the
# L1 volume into /srv/braukw/backups/ca2-auto/<timestamp>/ and keep
# the newest 4. Runs weekly under the ca2-backup systemd timer
# (Sun 03:30 host time); also runnable by hand. The snapshot pattern
# is Drill B's: a live tar of the volume through a helper container —
# disaster recovery, not a transactional backup; the restore path is
# proven by the Phase 5 Step 7 scratch drill. (One volume since the
# Filesystem Layout Fix, 2026-12-17; older backups hold l1+l2.)
set -euo pipefail
DEST_ROOT=/srv/braukw/backups/ca2-auto
TS=$(date +%Y%m%d-%H%M%S)
DEST="$DEST_ROOT/$TS"
mkdir -p "$DEST"
source "$(dirname "$0")/_volumes.sh"
docker run --rm -v "$L1_VOL":/l1:ro -v "$DEST":/backup debian:13-slim \
  sh -c 'tar czf /backup/ca2-volumes.tar.gz -C / l1'
ls -1dt "$DEST_ROOT"/*/ 2>/dev/null | tail -n +5 | xargs -r rm -rf
echo "ca2 backup written: $DEST/ca2-volumes.tar.gz"

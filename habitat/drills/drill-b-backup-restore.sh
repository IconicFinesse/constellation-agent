#!/bin/bash
# Drill B — backup/restore: snapshot both volumes, delete the L2 canary, restore from the backup alone.
# Usage: drill-b-backup-restore.sh <backup-dir>
set -euo pipefail
BACKUP_DIR="$(cd "${1:?usage: drill-b-backup-restore.sh <backup-dir>}" && pwd)"
source "$(dirname "$0")/_volumes.sh"
echo "== backup ($L1_VOL, $L2_VOL) =="
sudo docker run --rm -v "$L1_VOL":/l1:ro -v "$L2_VOL":/l2:ro -v "$BACKUP_DIR":/backup debian:13-slim \
  sh -c 'tar czf /backup/ca2-volumes.tar.gz -C / l1 l2'
ls -l "$BACKUP_DIR/ca2-volumes.tar.gz"
echo "== delete L2 canary =="
sudo docker run --rm -v "$L2_VOL":/l2 debian:13-slim rm /l2/canary.txt
echo "== restore =="
sudo docker run --rm -v "$L1_VOL":/l1 -v "$L2_VOL":/l2 -v "$BACKUP_DIR":/backup:ro debian:13-slim \
  sh -c 'tar xzf /backup/ca2-volumes.tar.gz -C /'
echo "== verify =="
sudo docker exec constellation-agent-2 sha256sum /l1/canary.txt /l2/canary.txt
echo "Both hashes must match canary.sha256."

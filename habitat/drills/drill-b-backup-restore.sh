#!/bin/bash
# Drill B — backup/restore: snapshot the L1 volume, delete the canary, restore from the backup alone.
# Usage: drill-b-backup-restore.sh <backup-dir>
set -euo pipefail
BACKUP_DIR="$(cd "${1:?usage: drill-b-backup-restore.sh <backup-dir>}" && pwd)"
source "$(dirname "$0")/_volumes.sh"
echo "== backup ($L1_VOL) =="
sudo docker run --rm -v "$L1_VOL":/l1:ro -v "$BACKUP_DIR":/backup debian:13-slim \
  sh -c 'tar czf /backup/ca2-volumes.tar.gz -C / l1'
ls -l "$BACKUP_DIR/ca2-volumes.tar.gz"
echo "== delete L1 canary =="
sudo docker run --rm -v "$L1_VOL":/l1 debian:13-slim rm /l1/canary.txt
echo "== restore =="
sudo docker run --rm -v "$L1_VOL":/l1 -v "$BACKUP_DIR":/backup:ro debian:13-slim \
  sh -c 'tar xzf /backup/ca2-volumes.tar.gz -C /'
echo "== verify =="
sudo docker exec constellation-agent-2 sha256sum /l1/canary.txt
echo "The hash must match canary.sha256."

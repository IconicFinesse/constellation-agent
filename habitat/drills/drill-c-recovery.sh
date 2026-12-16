#!/bin/bash
# Drill C — host-rebuild recovery: remove container, volumes AND image; restore from compose + backup only.
# Usage: CA2_BIND_LAN=<lan-ip> CA2_BIND_TAILNET=<tailnet-ip> drill-c-recovery.sh <backup-dir>
set -euo pipefail
BACKUP_DIR="$(cd "${1:?usage: drill-c-recovery.sh <backup-dir>}" && pwd)"
cd "$(dirname "$0")/.."
: "${CA2_BIND_LAN:?set CA2_BIND_LAN}" "${CA2_BIND_TAILNET:?set CA2_BIND_TAILNET}"
export CA2_BIND_LAN CA2_BIND_TAILNET
PROJECT=$(basename "$PWD")
echo "== teardown: container, volumes, image =="
sudo docker compose down -v --rmi local
echo "== recreate volumes from backup =="
sudo docker volume create "${PROJECT}_ca2_l1" >/dev/null
sudo docker volume create "${PROJECT}_ca2_l2" >/dev/null
sudo docker run --rm -v "${PROJECT}_ca2_l1":/l1 -v "${PROJECT}_ca2_l2":/l2 -v "$BACKUP_DIR":/backup:ro debian:13-slim \
  sh -c 'tar xzf /backup/ca2-volumes.tar.gz -C /'
echo "== rebuild + start from compose alone =="
sudo docker compose up -d --build
sleep 2
echo "== verify =="
curl -s "http://${CA2_BIND_LAN}:3220/health"; echo
sudo docker exec constellation-agent-2 sha256sum /l1/canary.txt /l2/canary.txt
echo "Health must answer and both hashes must match canary.sha256."

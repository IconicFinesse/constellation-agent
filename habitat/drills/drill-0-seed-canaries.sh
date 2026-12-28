#!/bin/bash
# Drill 0 — seed the canary file and record its sha256 (the evidence every drill is judged by).
# One layer since the Filesystem Layout Fix (2026-12-17): the canary is written as the ca user
# through the running service container (L1 is ca's layer now; the old L1-admin/L2-agent split is gone).
set -euo pipefail
cd "$(dirname "$0")/.."
sudo docker exec -u ca constellation-agent-2 sh -c 'echo "ca2 l1 canary — the one writable layer" > /l1/canary.txt'
sudo docker exec constellation-agent-2 sha256sum /l1/canary.txt | tee canary.sha256
echo "Recorded in canary.sha256"

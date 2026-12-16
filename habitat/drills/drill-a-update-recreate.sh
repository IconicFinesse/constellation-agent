#!/bin/bash
# Drill A — update-recreate: bump the image, recreate the container, canaries must survive byte-identical.
# Run from the stack directory on the host. Expects canary.sha256 recorded by drill-0-seed-canaries.sh.
set -euo pipefail
cd "$(dirname "$0")/.."
echo "== before =="
sudo docker exec constellation-agent-2 sha256sum /l1/canary.txt /l2/canary.txt
echo "== bump image marker to 0.1.1 and recreate =="
sed -i -E "s/ca2-habitat [0-9][0-9.]*/ca2-habitat 9.9.9-drillA/" Dockerfile
sudo docker compose up -d --build --force-recreate
sleep 2
echo "== after =="
sudo docker exec constellation-agent-2 sha256sum /l1/canary.txt /l2/canary.txt
echo "Compare against canary.sha256 — both hashes must match the seed record."
sudo docker exec constellation-agent-2 cat /opt/ca/VERSION

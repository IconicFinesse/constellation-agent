#!/bin/bash
# Drill 0 — seed the canary files and record their sha256 (the evidence every drill is judged by).
# L1 canary is written as root/admin (L1 is not writable by the ca user — that is the point).
# L2 canary is written as the ca user through the running service container.
set -euo pipefail
cd "$(dirname "$0")/.."
sudo docker exec -u root constellation-agent-2 sh -c 'echo "ca2 l1 canary — admin zone" > /l1/canary.txt'
sudo docker exec -u ca constellation-agent-2 sh -c 'echo "ca2 l2 canary — agent zone" > /l2/canary.txt'
sudo docker exec constellation-agent-2 sha256sum /l1/canary.txt /l2/canary.txt | tee canary.sha256
echo "Recorded in canary.sha256"

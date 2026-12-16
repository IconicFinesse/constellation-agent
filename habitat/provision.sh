#!/bin/bash
# One-time admin provisioning for a fresh CA2 habitat (run after the first
# `docker compose up`, and again after any Drill-C-style recovery onto fresh
# volumes): create L1's service corner and hand it to the service user.
# Everything else in L1 stays admin-owned. Usage: sudo bash provision.sh
set -euo pipefail
docker exec -u root constellation-agent-2 sh -c 'mkdir -p /l1/.service && chown ca:ca /l1/.service && chmod 700 /l1/.service'
echo "L1 service corner provisioned: /l1/.service (owner ca, mode 700)"
docker exec constellation-agent-2 ls -ld /l1/.service

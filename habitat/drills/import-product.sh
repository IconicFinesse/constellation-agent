#!/bin/bash
# Host-side product installer/updater for CA 2.0. The runtime image
# contains the CA program only; L1 is provisioned or updated from a
# release bundle prepared from a clean GitHub checkout on the host.
#
# Usage:
#   habitat/drills/import-product.sh --release /path/to/.product-release \
#     [--image ca2-habitat:0.1.0] [--volume constellation-agent-2_ca2_l1]
set -euo pipefail

RELEASE=""
IMAGE="ca2-habitat:0.1.0"
VOLUME=""
while [ $# -gt 0 ]; do
  case "$1" in
    --release) RELEASE="${2:?--release needs a directory}"; shift 2 ;;
    --image) IMAGE="${2:?--image needs a tag}"; shift 2 ;;
    --volume) VOLUME="${2:?--volume needs a name}"; shift 2 ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
[ -n "$RELEASE" ] || { echo "--release is required (directory with product.bundle and product-release.json)" >&2; exit 2; }
RELEASE="$(cd "$RELEASE" && pwd)"
test -s "$RELEASE/product.bundle" && test -s "$RELEASE/product-release.json" || {
  echo "release directory lacks product.bundle or product-release.json: $RELEASE" >&2; exit 1;
}
if [ -z "$VOLUME" ]; then
  VOLUME="$(docker volume ls -q | grep '_ca2_l1$' | head -1 || true)"
fi
[ -n "$VOLUME" ] || { echo "CA L1 volume not found; pass --volume NAME" >&2; exit 1; }

docker run --rm \
  -v "$VOLUME":/l1 \
  -v "$RELEASE":/release:ro \
  --entrypoint node \
  "$IMAGE" /opt/ca/backend/dist/import-product.js

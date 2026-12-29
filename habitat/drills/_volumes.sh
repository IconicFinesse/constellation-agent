# Resolve this stack's volume name (compose project prefix varies by directory).
# One writable layer since the Filesystem Layout Fix (2026-12-17).
L1_VOL=$(sudo docker volume ls -q | grep '_ca2_l1$' | head -1)
[ -n "$L1_VOL" ] || { echo "ca2 volume not found — is the stack up?" >&2; exit 1; }

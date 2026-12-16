# Resolve this stack's volume names (compose project prefix varies by directory).
L1_VOL=$(sudo docker volume ls -q | grep '_ca2_l1$' | head -1)
L2_VOL=$(sudo docker volume ls -q | grep '_ca2_l2$' | head -1)
[ -n "$L1_VOL" ] && [ -n "$L2_VOL" ] || { echo "ca2 volumes not found — is the stack up?" >&2; exit 1; }

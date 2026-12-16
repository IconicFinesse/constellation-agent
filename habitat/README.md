# CA 2.0 Habitat (Phase 0)

The empty home of Constellation Agent 2.0, proven before the agent moves in.

- `Dockerfile` — Debian 13 image skeleton: backend runtime, non-root `ca` service user, `/l1` + `/l2` zone layout.
- `placeholder/` — a stdlib-only placeholder service (health endpoint + sign-in shell). Replaced by the real backend in Phase 1.
- `compose.yaml` — the stack template. Deployment supplies `CA2_BIND_LAN` and `CA2_BIND_TAILNET` (the two bind addresses for the LAN and tailnet doors, port 3220).
- `drills/` — the lifecycle proofs: A update-recreate, B backup/restore, C host-rebuild recovery. Each judges by the L1/L2 canary files' sha256.

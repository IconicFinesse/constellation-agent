# CA 2.0 Habitat (Phase 0)

The empty home of Constellation Agent 2.0, proven before the agent moves in.

- `Dockerfile` — Debian 13 image: multi-stage (TypeScript build stage, lean runtime), non-root `ca` service user, `/l1` + `/l2` zone layout.
- `backend/` — the CA 2.0 backend service (TypeScript, Node stdlib only at runtime). Phase 1: contracts (events/trail types), L1 config, single-admin auth, provider layer, turn loop, tool dispatch + consent gate, and `run_code` via the runner.
- `runner/` — the sandbox runner sidecar: the only component holding the Docker socket. Runs each `run_code` task in a fresh disposable container from the sandbox image (network off, non-root, caps dropped, files in/out by archive hand-off only), then tears it down. Build the sandbox image with `docker compose --profile build-only build sandbox-image` before first use.
- `sandbox/` — the sandbox image definition (Node + Python, non-root `sandbox` user).
- `compose.yaml` — the stack template. Deployment supplies `CA2_BIND_LAN` and `CA2_BIND_TAILNET` (the two bind addresses for the LAN and tailnet doors, port 3220).
- `drills/` — the lifecycle proofs: A update-recreate, B backup/restore, C host-rebuild recovery. Each judges by the L1/L2 canary files' sha256.

# habitat/ — CA 2.0 container habitat

## Purpose
The custom Debian container that is Constellation Agent 2.0's home: image skeleton (L0), the L1/L2 volume layout, the compose stack, and the lifecycle drill scripts. Phase 0 proves this habitat empty, before any agent code exists.

## Ownership
Owned by the CA 2.0 rebuild (owner-approved direction, 2026-12-15). The repo root's browser-first preference governs the v1 line on `main`; this subtree is the owner's explicit, recorded exception for the `ca2` branch line — the 2.0 thesis relocates the agent into this container, with the web UI as a thin window.

## Local Contracts
- Image = L0 shipped system, replaced whole by an update; L1 (admin config) and L2 (agent world) are separate named volumes, never part of the image.
- The placeholder service is Phase 0 scaffolding only (health + sign-in shell). The real backend replaces it in Phase 1.
- No private network addresses, hostnames, credentials, or maintainer identity in any file here — bind addresses and site specifics are supplied by the deployment environment.
- No resource caps or limits beyond Docker/Compose defaults unless the owner approves them as a recorded decision.

## Work Guidance
- Build one image at a time on the deployment host.
- Every lifecycle claim (update, backup/restore, recovery) is proven by the drill scripts in `drills/` against the canary files, not assumed.

## Verification
- `docker compose config` validates the stack.
- `drills/` scripts A/B/C pass with canary sha256 evidence (see the Phase 0 build plan in the project record).

## Child DOX Index
- None yet; `placeholder/` and `drills/` are owned by this doc until they grow their own contracts.

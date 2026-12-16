# habitat/ — CA 2.0 container habitat

## Purpose
The custom Debian container that is Constellation Agent 2.0's home: image skeleton (L0), the L1/L2 volume layout, the compose stack, the lifecycle drill scripts, the backend engine (`backend/`), and the web window (`window/`). Phase 0 proved the habitat empty; Phase 1 built the engine inside it; Phase 2 builds the window over the engine.

## Ownership
Owned by the CA 2.0 rebuild (owner-approved direction, 2026-12-15). The repo root's browser-first preference governs the v1 line on `main`; this subtree is the owner's explicit, recorded exception for the `ca2` branch line — the 2.0 thesis relocates the agent into this container, with the web UI as a thin window.

## Local Contracts
- Image = L0 shipped system, replaced whole by an update; L1 (admin config) and L2 (agent world) are separate named volumes, never part of the image.
- The backend service lives in `backend/` (TypeScript, Node stdlib only at runtime; typed event/trail contracts in `backend/src/types.ts`). It replaced the Phase 0 placeholder in Phase 1 Step 1. Admin auth is single-admin: scrypt hash + token secret in L1's service corner (`.service/`, ca-owned, admin-provisioned — see `provision.sh`); provider keys likewise live in the service corner and are never present in the sandbox or any agent-visible environment. The provider layer (`backend/src/provider.ts`) is the single funnel for model calls: streaming, TTFT/usage capture, reader released on every exit path, abort-aware. The trail (`backend/src/trail.ts`) is durable JSONL in L2 `engine-log/`, validated on write and read, pruned to the configured ring. The turn loop (`backend/src/engine.ts`) is the single state model: session history (`backend/src/sessions.ts`, atomic JSON in L2 `sessions/`) is saved before the model call and after the reply, the trail pair brackets every turn, and there is no global watchdog or iteration cap — turns end by answering, erroring, being stopped, or holding at the consent gate. Tools are manifests (`backend/src/tools.ts`: name, schema, risk class, own timeout; all confined to L2 by path resolution) dispatched via `backend/src/dispatch.ts`; gated tools hold in the `GateBroker` (`backend/src/gate.ts`) until the admin decides via `/api/holds`, and every hold, decision (with wait time), and dispatch lands in the trail. A hold is released ONLY by a decision: the gate takes no abort signal, and once a turn parks at the gate it detaches from the client's connection (the engine stops consulting the client signal) and runs to completion when the decision arrives, settling into the session record — a closed tab is not a decision (Phase 2 Step 4 battery, B2). `/api/holds` serves a stable mapped shape (`callId, name, args, sessionId, sinceTs, reason`), never the broker's raw internals. The tool-manifest digest is part of the prompt prefix. `run_code` executes only through the sandbox runner sidecar (`runner/`): the backend never holds the Docker socket, the runner enforces policy (fixed sandbox image from `sandbox/`, network none, non-root, CapDrop ALL, archive hand-off in, declared outputs out, container always torn down), and sandbox facts (task id, exit code) land in the trail's dispatch step.
- The window (`window/`, TypeScript, no framework, compiled to static files served by the backend at `/` with assets under `/static/`) is a thin projection of backend state: it holds no truth of its own — every view re-derives from the session and trail records, so refresh, reconnect, and second-device views agree by construction. Its only local state is the auth token and ephemeral UI choices. The window consumes the backend's typed `TurnEvent` contract (`backend/src/types.ts`) verbatim — event fields are `tool`, `status`, `approved`, never synonyms like `name`/`ok`/`decision` (the Step 7 acceptance fix: chips rendered "✗ tool" / "✗ denied" from fields that do not exist); a backend contract test (`backend/tests/step7.test.ts`) pins the emitted shapes. The Phase 1 harness page was retired at Phase 2 Step 5 (its functions absorbed by the window's Settings/Approvals/Trail surfaces); the shell HTML remains only as the fallback at `/` when no window build is present.
- No private network addresses, hostnames, credentials, or maintainer identity in any file here — bind addresses and site specifics are supplied by the deployment environment.
- No resource caps or limits beyond Docker/Compose defaults unless the owner approves them as a recorded decision.

## Work Guidance
- Build one image at a time on the deployment host.
- Every lifecycle claim (update, backup/restore, recovery) is proven by the drill scripts in `drills/` against the canary files, not assumed.

## Verification
- `docker compose config` validates the stack.
- `drills/` scripts A/B/C pass with canary sha256 evidence (see the Phase 0 build plan in the project record).
- Backend unit tests run inside the image build (`backend/tests/`, Node's built-in runner); the window compiles in the same build stage, so a window type error fails the image.

## Child DOX Index
- None yet; `backend/`, `window/`, and `drills/` are owned by this doc until they grow their own contracts.

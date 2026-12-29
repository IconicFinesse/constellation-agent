# AGENTS.md — L0, the shipped system

This tree runs on DOX (the AGENTS.md discipline, after agent0ai/dox):
AGENTS.md files are binding work contracts for their subtrees. This
file is the root contract for L0. The writable layer (L1) has its own
rail — this one governs the shipped system only.

## Purpose

L0 is Constellation Agent 2.0 as shipped: the backend engine, the web
window, the shipped modules, the authoring kit, the sandbox runner.
It is read-only in the running habitat and is replaced whole by an
update; nothing here is edited at runtime.

## Read before editing (for agents working on the source)

1. Read this rail.
2. Walk to the subtree you will touch and read every AGENTS.md along
   the route; the nearest doc is the local contract.
3. If docs conflict, the closer doc governs local details — but no
   child doc may weaken DOX.

## Update after editing

Every meaningful change requires a DOX pass: update the closest
owning AGENTS.md when purpose, scope, contracts, or structure change;
refresh indexes; remove stale text immediately. When a contract
changes, its document in `_core/documentation` changes in the same
commit.

## Local contracts

- The backend never holds the Docker socket; the runner sidecar does.
- Module server halves import only `ca:broker`; window halves only
  `ca:host`. The loader enforces both.
- Keys and credentials live in L1's `.service/` corner, never here,
  never in a prompt, never in the sandbox.
- The trail is the record: a claim the trail does not show did not
  happen.

## Child DOX Index

- `backend/` — the engine: turn loop, tools, gate, trail, module host.
- `window/` — the thin web window; it holds no truth of its own.
- `modules/_core/<name>/AGENTS.md` — each shipped module's contract
  (admin, agent, agent-page, approvals, browser, dashboard,
  dashboard-welcome, documentation, file-explorer, menu, panels,
  reference, settings, skills, spaces, time-travel, topbar).
- `authoring/` — the agent authoring kit (the development skill, the
  module template, seeded skills).
- `runner/`, `sandbox/` — the sandbox sidecar and its image.
- `drills/` — lifecycle and backup scripts.

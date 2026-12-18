# Constellation Agent 2.0 — Overview

Constellation Agent is **modules all the way down**. The application
you are looking at — the dashboard, the chat, the panels, this page —
is composed at runtime from modules. There is no hardcoded app
underneath them; remove a module and its surfaces go with it.

## The shape of the system

- **The backend** (the engine) lives in a container: the agent, its
  tools, its records. It holds the provider key, runs the turn loop,
  keeps the trail, and enforces the consent gate.
- **The window** is a thin host in the browser. It discovers modules,
  composes their surfaces into seams, and brokers every call they make
  to the backend. The window holds no truth of its own — every view
  re-derives from backend records.
- **Modules** live in two roots: the shipped image (read-only,
  replaced whole by an update) and the writable layer (yours — it
  survives updates). The writable root wins per file when both carry
  the same path.

## Layers

- **L0** — the system layer: the image (backend, window, shipped
  modules). Read-only, and browsable from the Files page.
- **L1** — the one writable layer: config, the `.service` corner,
  the agent's world (modules, spaces, sessions, the trail,
  workspaces), and the user's `brauk/` home. The `modules/` and
  `spaces/` trees in L1 are git-versioned; every change is a commit
  (see Time Travel).

## Doors

The window is reachable on the LAN and the tailnet only. There is no
public door. The sandbox runner — the only component that can start
code containers — publishes no ports at all.

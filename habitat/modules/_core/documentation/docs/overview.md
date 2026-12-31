# Constellation Agent 2.0 — Overview

Constellation Agent is **modules all the way down**. The operating
system you are looking at — the Menu Bar, Dock, Desktop, Spaces, Agent,
Settings, Admin, and this page — is composed at runtime from modules.
The backend engine and window shell are boot machinery; the shipped
product modules are editable source.

That runtime composition — Menu Bar, Dock, Desktop, Spaces, Settings,
and Agent — is **Constellation OS**. Its surfaces, the versioned `shell`
contract, and how a module plugs in are covered in
[Constellation OS](docs/constellation-os.md).

## The shape of the system

- **The backend** (the engine) lives in L0: the agent, tools, gate,
  records, and module host. It holds no Docker socket.
- **The window** is a thin browser host in L0. It discovers modules,
  composes their surfaces, and brokers every call. It holds no truth.
- **Modules** come from two roots. Private L2 modules are authored in
  `modules/<author>/<name>/`. Shipped `_core` modules live in the L1
  product checkout and are edited in place rather than copied. L0 holds
  no product modules.

## Layers

- **L0** — the CA program image: backend, window, compiler, module
  host, `VERSION`. Read-only and browsable; no product copy.
- **L1** — editable product source at `/l1/system`: shipped `_core`
  modules, authoring kit, starter assets, and product rail. It is
  provisioned and updated by the host from GitHub release bundles, with
  validated changesets and staged updates (see **The Layers**).
- **L2** — private lived-in state at `/l1`: config, `.service/`, private
  modules, spaces, memory, skills, identity, sessions, trail, workspaces, and
  `brauk/`. It has its own git history with no public remote.

## Doors

The window is reachable on the LAN and the tailnet only. There is no
public door. The sandbox runner — the only component that can start
code containers — publishes no ports at all.

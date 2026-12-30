# <Module Name> — module notes

Preset: **service** — a server-only module (no view or store) with one safe
starter tool backed by broker storage.

## Purpose

A UI-less module for tools or hooks. It declares `server: server.ts` with no
view/store and keeps `shell.app: false` / `launcher: false`, so it is not a
routed application or Applications entry.

## Surfaces

- View: none.
- Shell: explicit `shell.version: 1` with `app: false`, `launcher: false` —
  tool-only module, absent from the application catalog.
- Seams opened: none.
- Contributions made: none.

## Tools

| Tool | Gate | Reach | Notes |
| --- | --- | --- | --- |
| `my_module_ping` | safe | storage | Increments the `pings` counter in module storage and answers `pong (n)`. |

## Storage

- `pings` — a decimal counter as a string, read/written through the broker's
  `ctx.storage` inside the server half.

## Etiquette specific to this module

Server halves import only `ca:broker` types and their own files. Declare every
tool in `module.yaml` with its real gate and reach, and handle every declared
tool in `register(broker)`.

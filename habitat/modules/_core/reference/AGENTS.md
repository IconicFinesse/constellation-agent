# Reference — module notes

## Purpose

The living example of the module contract: one safe tool with namespaced
storage, one view + store pair, one open seam. It exists to be read and
copied (its source is also seeded into the writable layer at
`authoring/reference-module/` by the authoring kit). It is deliberately
quiet: no hooks, nothing gated, no prompt presence.

## Surfaces

- View: reports the module index through the brokered API.
- Seams opened: `reference-notes` — contributions from any module render
  under "Notes from other modules".
- Contributions made: none.

## Tools

| Tool | Gate | Reach | Notes |
| --- | --- | --- | --- |
| `reference_ping` | safe | storage | Increments the `pings` counter, answers `pong (n)`. |

## Storage

- `pings` — a decimal counter as a string.
- Since Phase 4 Step 6 the view also reads `pings` back through the
  broker's `moduleStorage()` door (read-only, confined to this
  module's own storage) — the living example of the data door.

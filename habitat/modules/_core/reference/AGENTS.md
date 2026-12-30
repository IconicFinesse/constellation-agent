# Reference — module notes

## Purpose

The living example of the module contract: one safe tool with namespaced
storage, one view + store pair, one open seam, an explicit application
manifest, one contributed Settings pane, a Desktop widget, shell commands/
menu, and a context provider — with shared state across the app, Settings
pane, and widget. It exists to be read and copied (read the shipped copy at
`L1/modules/_core/reference/`). It is deliberately quiet: no hooks, nothing
gated, no prompt presence.

## Surfaces

- View: reports the module index through the brokered API, shows the shared
  Settings note (`#ref-note`) and `reference_ping` counter (`#ref-pings`),
  and has a Refresh control for both.
- App: explicit `shell` metadata makes the routed view a launchable
  application (`app: true`, `launcher: true`).
- Commands/menu (0.109.0): `shell.commands` declares `open` and
  `settings` route commands; `shell.menus` attaches a `Reference` menu
  that appears in the Menu Bar only while Reference is the active app.
  Both commands surface in Dock search.
- Desktop widget (0.110.0): `widgets: reference` (spans 1/2, multiple,
  companion) at `ext/widgets/reference.html` + `panel.ts` reads
  per-instance `label` and `note` config through `host.widget.config`
  and reports its instance id — two placements demonstrate independent
  configuration. It also shows the shared Settings note
  (`.ref-panel-shared-note`) and `reference_ping` counter (`.ref-panel-pings`)
  read through the owner's brokered API; config label/note still override
  the local heading/note.
- Shared state (OS Item 6): the Settings pane saves the `settings-note` KV
  key through `host.storage`; the app (`#ref-note`) and widget
  (`.ref-panel-shared-note`) read that same key. The server tool increments
  module storage `pings`, which the app (`#ref-pings`), Settings pane
  (`#reference-settings-pings`), and widget (`.ref-panel-pings`) read through
  `host.api.moduleStorage('pings')`.
- Settings pane: `shell.settings` declares the `reference` pane; Settings
  owns the frame, while the host mounts `settings-pane.html` +
  `settings-pane.ts` with this module's own API. It saves a note through
  `host.storage` and reads the `pings` file through `moduleStorage()`.
- Context provider (0.112.0): the manifest declares `shell.context`
  (`reference`, title, description, permitted commands `open` and
  `settings`); `store.ts` publishes a concise summary with
  `host.shell.publishContext('reference', { summary, actions })` while
  mounted and clears it on unmount, so the Agent context strip shows
  provenance and only those actions and disappears when this provider is
  unavailable. No private or neighbor data crosses the contract.
- Seams opened: `reference-notes` — contributions from any module render
  under "Notes from other modules".
- Contributions made: none.

## Tools

| Tool | Gate | Reach | Notes |
| --- | --- | --- | --- |
| `reference_ping` | safe | storage | Increments the `pings` counter, answers `pong (n)`. |

## Storage

- `pings` — a decimal counter as a string.
- `kv/settings-note` — the note saved from the contributed Settings pane,
  written through `host.storage` under Reference's own KV namespace; the app
  and widget read the same key.
- Since Phase 4 Step 6 the view also reads `pings` back through the
  broker's `moduleStorage()` door (read-only, confined to this
  module's own storage) — the living example of the data door.

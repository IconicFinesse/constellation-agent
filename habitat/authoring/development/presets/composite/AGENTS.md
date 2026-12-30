# <Module Name> — module notes

Preset: **composite** — app + Settings pane + Desktop widget + menu command +
context provider + safe starter tool, all sharing coherent state through the
brokered APIs.

## Purpose

The full worked example of a module using every contract surface at once.
The Settings pane, app, and widget read the same module state; the safe tool
maintains a counter the surfaces read through the read-only storage door.

## Surfaces

- View: `view.html` + `store.ts` — reports the module index, reads the shared
  Settings note (`#mm-note`) and the ping counter (`#mm-pings`), offers a
  Refresh control, and publishes the `my-module` context summary while mounted
  (clears it on unmount).
- Settings pane: `settings-pane.html` + `settings-pane.ts` — declared as pane
  `my-module` in `shell.settings`; saves the shared `settings-note` KV key and
  reads the `pings` counter through `moduleStorage()`.
- Desktop widget: `widgets: card` (`spans: [1, 2]`, `multiple: true`, config
  `label`/`note`) at `ext/widgets/card.html` + `panel.ts`. Instance config
  label/note override the local heading/note; the shared Settings note
  (`.mm-panel-shared-note`) and ping counter (`.mm-panel-pings`) render
  alongside them.
- Commands/menu: `shell.commands` declares `open` and `settings` route
  commands; `shell.menus` attaches a `my-module` menu for the active app.
- Context provider: `shell.context` declares `my-module` with permitted
  commands `open` and `settings`.
- Seams opened: `my-module-footer` — rendered in the view for contributions.
- Contributions made: none.

## Tools

| Tool | Gate | Reach | Notes |
| --- | --- | --- | --- |
| `my_module_ping` | safe | storage | Increments the `pings` counter in module storage, answers `pong (n)`. |

## Storage

- `pings` — a decimal counter as a string, written by the server tool through
  `ctx.storage`, read by app, Settings pane, and widget via
  `host.api.moduleStorage('pings')`.
- `kv/settings-note` — the shared note saved from the Settings pane through
  `host.storage`, read by the app and widget with the same `host.storage` key.

## Etiquette specific to this module

Keep the shared state keys (`pings`, `settings-note`) identical across the
server, app, pane, and widget. Preserve the pane/selectors and widget
`data-panel-store`; clean up listeners and context in `unmount()`.

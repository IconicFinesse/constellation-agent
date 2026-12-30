# <Module Name> — module notes

Preset: **settings** — a Settings-only module with one contributed pane and
an internal example view, both sharing a note through module KV.

## Purpose

A small module whose main surface is its own Settings pane. The pane is
declared in `module.yaml` under `shell.settings` and mounted by Settings
using this module's own brokered API. `shell.app: false` and
`shell.launcher: false` keep it out of the Launcher and Applications menu
by default; the internal example view is still available at its module
route for development.

## Surfaces

- Settings pane: `settings-pane.html` + `settings-pane.ts` — declared as
  pane `my-module` in `shell.settings`; saves the `settings-note` key
  through `host.storage`.
- Internal view: `view.html` + `store.ts` — reads the same `settings-note`
  key from `host.storage` and refreshes on demand. Not a launcher app.
- Seams opened: none.
- Contributions made: none.

## Tools

None — this preset is window-only (Settings pane plus internal view).

## Storage

- `kv/settings-note` — the shared note saved from the Settings pane and
  read by the app (both through the contributor-scoped `host.storage`).

## Etiquette specific to this module

Keep the pane selectors prefixed and clean up listeners in `unmount()`.
Leave `shell.app`/`shell.launcher` false unless the module later needs a
launcher app. Update this file whenever the manifest, state keys, or
surfaces change.

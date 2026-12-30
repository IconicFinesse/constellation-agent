# <Module Name> — module notes

Preset: **settings** — an application plus a contributed Settings pane that
share one note through module KV.

## Purpose

A small app with its own Settings pane. The pane is declared in
`module.yaml` under `shell.settings` and mounted by Settings using this
module's own brokered API.

## Surfaces

- View: `view.html` + `store.ts` — reads the shared note from `host.storage`
  (`settings-note`) and refreshes on demand.
- Settings pane: `settings-pane.html` + `settings-pane.ts` — declared as
  pane `my-module` in `shell.settings`; saves the same `settings-note` key
  through `host.storage`.
- Seams opened: none.
- Contributions made: none.

## Tools

None — this preset is a window-only app plus Settings pane.

## Storage

- `kv/settings-note` — the shared note saved from the Settings pane and
  read by the app (both through the contributor-scoped `host.storage`).

## Etiquette specific to this module

Keep the pane selectors prefixed and clean up listeners in `unmount()`.
Update this file whenever the manifest, state keys, or surfaces change.

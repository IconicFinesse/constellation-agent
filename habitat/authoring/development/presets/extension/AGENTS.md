# <Module Name> — module notes

Preset: **extension** — an application that opens its own seam and contributes
an HTML fragment into `_core/reference`'s `reference-notes` seam.

## Purpose

A small app that demonstrates both sides of seams: its own `my-module-footer`
seam is rendered in the view for other modules to fill, and it contributes a
guest fragment into another module's standing seam.

## Surfaces

- View: `view.html` + `store.ts` — reports the module index and names the open
  seam and contribution through the brokered API.
- Seams opened: `my-module-footer` — rendered in `view.html` via
  `<x-extension seam="my-module-footer">`.
- Contributions made: `ext/html/reference-notes/note.html` renders inside the
  Reference module's `reference-notes` seam (guest fragment, static HTML).
- Shell: launcher-visible app (`app: true`, `launcher: true`).

## Tools

None — this preset has no server half.

## Storage

None — no module storage or KV keys.

## Etiquette specific to this module

A contribution is a guest in someone else's surface: keep it small,
self-contained, and removable so the seam closes cleanly if this module is
deleted.

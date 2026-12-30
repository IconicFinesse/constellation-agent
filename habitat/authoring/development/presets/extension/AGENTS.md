# <Module Name> — module notes

Preset: **extension** — an extension-only shell contribution and seam
fragment with no application surface.

## Purpose

A module that extends the shell and another module's surface without
becoming an app. It contributes a shell command and a guest HTML fragment,
while `shell.app: false` and `shell.launcher: false` keep it out of the
Launcher and Applications menu; there is no view or app store.

## Surfaces

- Shell command: `<name>-docs` (declared in `shell.commands`) opens the
  Documentation app at `#/m/_core/documentation`; it appears in the shared
  command list and Dock search.
- Contributions made: `ext/html/reference-notes/note.html` renders inside
  the Reference module's `reference-notes` seam (guest fragment, static
  HTML).
- Seams opened: none.
- App/view: none by default.

## Tools

None — this preset has no server half.

## Storage

None — no module storage or KV keys.

## Etiquette specific to this module

A contribution is a guest in someone else's surface: keep it small,
self-contained, and removable so the seam closes cleanly if this module is
deleted. Declare shell UI contributions (commands, menus, status entries)
instead of adding a view unless the module truly needs its own app.

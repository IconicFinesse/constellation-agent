# _core/dock — module notes

## Purpose

The Dock (0.109.0) is the Constellation OS persistent launcher and
search surface. It is a module (`shell.app: false`), not floating
windows: the shell opens a `dock-bar` seam in a fixed footer outside the
router stage, and this module's fragment mounts its own store. It is
analogous to a menu-bar surface in a desktop OS, adapted to the web
shell.

## What it owns

- `ext/html/dock-bar/dock.html` — fragment root `.os-dock` carrying
  `data-panel-store="store.ts"`; search field/results, item strip,
  Customize toggle and panel.
- `store.ts`:
  - **Automatic applications** from `host.shell.listApps()` (every
    loaded launcher-visible app), ordered by versioned pins then
    alphabetical; clicking calls `host.shell.openApp(id)`. Active app is
    marked via `host.shell.onActiveApp()`.
  - **Search** over apps, all declared Settings pages
    (`host.shell.listSettings()`, including module-contributed panes),
    and visible typed commands (`host.shell.listCommands()`); results
    run through `openApp`, `openSettings(ownerId, paneId)`, or
    `runCommand(id)`. Keyboard Arrow/Enter/Escape and click selection.
  - **Pins and order** persisted in this module's own KV record
    `preferences` at schema `{ version: 1, pins: string[] }` via
    `host.storage`. An unsupported/newer/invalid schema is shown as
    defaults and **never overwritten**; the Customize panel surfaces the
    warning. Pin/unpin and up/down reorder only write version 1.
  - Refreshes on mount, window focus, and the shell's
    `ca:shell-registry-changed` event (Admin rescan dispatches it).
- `style.css` — dock glass bar, result popup, customize panel,
  responsive/mobile layout; uses shell OS tokens (`--os-*`).

## Contracts to keep

- No floating-window behavior, no cross-module DOM access. All entries
  and actions arrive through the typed `host.shell` registry and actions
  through `host.shell.runCommand`.
- Do not overwrite unknown preference schemas. Future schema changes
  must migrate old pins instead of silently dropping them.
- Keep the Dock a shell-owned surface: the shell exposes `dock-bar` and
  reports insets via `host.shell.chrome().bottom` so the citizen and
  stage padding clear it.

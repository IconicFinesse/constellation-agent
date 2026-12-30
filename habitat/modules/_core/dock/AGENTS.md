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
  `data-panel-store="store.ts"`; search field/results, pinned item strip,
  More applications toggle + popover, Customize toggle and panel.
- `store.ts`:
  - **Automatic applications** from `host.shell.listApps()` (every
    loaded launcher-visible app), ordered by versioned pins then
    alphabetical; clicking calls `host.shell.openApp(id)`. Active app is
    marked via `host.shell.onActiveApp()`. Since 0.115.0 (OS-1) the Dock
    shows the pinned apps plus a **More** popover for every unpinned
    launcher app (never hiding an app from the launcher surface);
    `DEFAULT_DOCK_PINS` is the seven-app default set (Spaces, Agent,
    Files, Documentation, Time Travel, Approvals, Settings). `More` marks
    `is-active`/`aria-current="page"` when the active app lives there.
  - **Search** over apps, all declared Settings pages
    (`host.shell.listSettings()`, including module-contributed panes),
    and visible typed commands (`host.shell.listCommands()`); results
    run through `openApp`, `openSettings(ownerId, paneId)`, or
    `runCommand(id)`. Keyboard Arrow/Enter/Escape and click selection.
  - **Pins and order** persisted in this module's own KV record
    `preferences` at schema `{ version: 2, pins: string[] }` via
    `host.storage`. `loadPrefs` migrates v1 pins (`{version:1,pins}`) to
    v2 — non-empty v1 pins preserved in order; untouched/empty v1 gets
    `DEFAULT_DOCK_PINS`. An unsupported/newer/invalid schema is shown as
    defaults and **never overwritten**; the Customize panel surfaces the
    warning. Pin/unpin and up/down reorder only write version 2.
    Pinned rows come first (in pin order), then unpinned alphabetically;
    toggle buttons carry `aria-pressed` and full accessible names.
  - Refreshes on mount, window focus, and the shell's
    `ca:shell-registry-changed` event (Admin rescan dispatches it).
- `style.css` — dock glass bar, result popup, More/Customize panels,
  responsive layout; uses shell OS tokens (`--os-*`). Default labels are
  never clipped at desktop width (7 pins + More fit); labels hide at
  ≤980px and the narrow/mobile rows preserve icon-only sizes. Escape and
  outside pointerdown close More/Customize and return focus to the
  opener; reduced-motion disables all dock transitions.

## Contracts to keep

- No floating-window behavior, no cross-module DOM access. All entries
  and actions arrive through the typed `host.shell` registry and actions
  through `host.shell.runCommand`.
- Do not overwrite unknown preference schemas. Future schema changes
  must migrate old pins instead of silently dropping them.
- Keep the Dock a shell-owned surface: the shell exposes `dock-bar` and
  reports insets via `host.shell.chrome().bottom` so the citizen and
  stage padding clear it.

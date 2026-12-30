# Migration and Troubleshooting

This habitat's persisted records upgrade forward explicitly, keep history,
and never rewrite an unknown newer schema. This guide covers the pre-OS
Desktop and Space layouts, rollback, and the common ways a module or shell
surface fails visibly.

## Upgrading pre-OS records

### Desktop layout v1 → v2

The protected Desktop record lives at `L2/dashboard/layout.json` (module
`_core/dashboard`). Its legacy shape is `{ "version": 1, "tiles": [...] }`.

- A v1 record is migrated **explicitly on first read**: instance ids,
  widget types, spans, hidden state, and ordering are preserved exactly,
  and `shortcuts` starts empty. The migration is a versioned private write
  (`desktop migrate v1 -> v2`), so Time Travel keeps the prior v1 record.
- A missing record is seeded once from the product starter at
  `L1/starter/dashboard/layout.json`. An existing v2 record is never
  auto-rewritten; **Restore starter** is an explicit versioned write.
- Records with a version newer than 2 are refused and left untouched.
  Corrupt records report an error and point at Time Travel rather than
  guessing a repair.
- There is no delete verb for the Desktop in the UI, API, or agent tools.

### Space layout v1 → v2

A Space is `L2/spaces/<id>/space.yaml` plus `widgets/`. Legacy v1 carried
only `widget_order` and `layout`.

- A v1 record **reads** as v2 **Canvas** mode without moving cards or
  rewriting the file on read. Its first **write** migrates the record to
  v2, preserving every Canvas placement; `layout:` remains the readable
  and writable alias for each surface's Canvas placement.
- Schema v2 adds `version: 2`, `mode` (`canvas` | `focus` | `tiling`),
  `focused`, and `surfaces[]` of `{ instance, owner, kind, widgetId?,
  config?, presentation?, placement }`. Focus and Tiling render the same
  surface instances and never modify saved Canvas placements.
- Records newer than schema v2 are refused untouched on read and write.
  A space import accepts v1 or v2 archives and refuses a future schema
  before writing any file.

### Preserved semantics

Starter assets seed only when the matching private record is absent.
Space instructions, deep links, imports/exports, and Time Travel remain
compatible across both schema versions. Never replace or merge private
records by hand to simplify an upgrade.

## Rollback and restore

- **Before an upgrade:** copy `L2/dashboard/layout.json` and the
  `L2/spaces/` tree, or take a volume snapshot/weekly backup of the `/l1`
  volume. The volume holds both product source (`system/`, L1) and private
  state (L2), so one snapshot restores the estate consistently.
- **In-habitat rollback:** Time Travel's Private/System/Both selector
  applies Travel (hard-resets only the selected repository and preserves
  the head left behind) or Revert (lands an inverse commit). The v1→v2
  Desktop migration and the first Space write are ordinary commits; revert
  or travel returns the prior record. Under current code a restored v1
  record migrates again on its next read/write; an older pre-OS image
  reads it as v1 natively.
- **Restoring a pre-upgrade copy:** stop the habitat, restore the record
  files or whole volume from the backup as a unit, and start again. Do not
  mix v1 and v2 fields in one file, and do not overwrite a newer-schema
  record with an older one. If product source drifted, restore it through
  `system_reset` / the host release import (see **The System Layer**).
- To roll back to an old program image on a migrated volume, pair that
  image with the matching pre-upgrade volume snapshot. Exercise any
  upgrade/restore on a copy or scratch habitat first.

## Authoring presets and presentation

New modules start with `module_scaffold`, which asks **What are you
making?** and scaffolds one of the six presets (application, settings,
widget, extension, service, composite) from the L1 authoring kit. Private
modules can then edit presentation flags and add capabilities in **Admin →
Modules → Presentation & Integration** (`shell.app`, `shell.launcher`,
`visible`/`enabled` flags of already-declared commands, plus non-destructive
Add actions for Settings pane, widget, menu & command, and background
service). Existing files, declarations, tools, widgets, Settings panes,
commands, and private data are untouched, each add/edit is a versioned
private commit, and shipped `_core` modules use gated `system_edit` instead.
Presentation saves refuse shipped modules (403), unknown fields or command
ids, and `launcher: true` with `app: false`; overwrite/conflict adds refuse
with 409 and menu/command adds require a module view.
Details and the preset table are in [Authoring Modules](docs/authoring.md)
and `L1/authoring/development/SKILL.md`.

Now that a module exists, the load failures to expect are:

- **Bad or missing manifest.** `status: no-manifest` with
  `module.yaml not found`, or `status: error` with `manifest invalid` or
  the validator's message. Whitespace-sensitive YAML is the usual cause:
  quote descriptions containing `: `, and write list values as one-line
  JSON arrays (`["a", "b"]`). Strict `shell:` checks reject unknown
  fields, bad versions/ids, `shell.app` without a view, `launcher` without
  an app, and missing declared files.
- **Missing declared shell files.** A declared view/pane file that does
  not resolve fails the whole module: `shell.app view not found: <view>`,
  `settings pane "<id>" view not found: <file>`, or
  `settings pane "<id>" store not found: <file>`.
- **Compile errors.** `server compile failed: ...` or
  `store compile failed: ...` carries the first compiler lines. A missing
  module type appears as `module imports are restricted: '<spec>' is not
  available to modules (host surface + own files only)`; the browser and
  server loaders enforce the same boundary at load time.
- **Refused imports.** Server halves may import only `ca:broker` and
  their own relative files; anything else fails with `module imports are
  restricted: '<spec>' is not available to server halves (broker + own
  files only)` or `... escapes the module's own files`. Window stores may
  import only `ca:host` and their own relative files (with `.js`
  extensions).
- **Missing fragments.** A Desktop/Space widget with no
  `ext/widgets/<id>.html` (or legacy `ext/tiles/<id>.html`) renders
  `Widget failed: <title>` with `widget view not found: ...`; a missing
  seam fragment simply contributes nothing. An undeclared widget type
  shows the Desktop placeholder `Widget unavailable` and keeps its
  placement in the layout.
- **Tool declaration mismatches.** Loaded modules keep warnings in the
  index: `tools declared but no server half to handle them`, `tool X
  declared but no handler registered`, `handler for undeclared tool X
  ignored`, and `tool X refused: collides with a core tool` (core always
  wins the name).

## Shell resilience and failed surfaces

- Apps, Dock entries, Applications menus, Settings pages, commands, and
  context providers are built only from the loaded-module registry. A
  failed module contributes nothing to those surfaces; rescan refreshes
  Dock and Settings live through the `ca:shell-registry-changed` event.
- A failed widget or widget store is isolated as a **named failed
  surface**: `Widget failed: <title>` with a short reason (clipped to 180
  chars). Siblings keep rendering, the placement stays in the record, and
  the Desktop reports how many widgets failed. A failed panel inside a
  widget marks the enclosing widget too.
- A failed Settings pane is isolated; the host tears down the prior pane's
  CSS and unmounts its store before mounting the replacement.
- Widget and panel stores are retired before recomposition, so repeated
  move/resize/configure/open/close cycles leave no duplicate listeners or
  polling. Failed code widgets and failed Space app surfaces mark their
  card/placeholder instead of breaking the Space.
- Context summaries appear only while their declared provider is mounted
  and available; `clearContext`, unmount, or leaving the route removes
  them, and undeclared providers or actions are rejected.

## Diagnosing a blank window or missing tools

1. **Read the module index first.** Admin → **Modules** shows every
   module's status, load error, warnings, tools, and hooks; the same data
   is at `GET /api/modules`. `status: error` or `no-manifest` means the
   module is not loaded — fix the reported manifest/compile/import error
   and rescan (`POST /api/admin/modules/rescan`) or reload.
2. **Check authentication and the cookie.** Compiled module stores are
   browser ES module imports; they carry the session cookie, not the
   Authorization header. If static fragments render but Dock/Settings/
   panel controls stay empty, verify the session is real (sign in again)
   and hard-reload; a missing cookie gives 401 store imports.
3. **Do not trust a backend-only test pass for window stores.** A store
   TypeScript error can pass the backend suite and blank the window.
   Validate the product modules (the full scan/compile) or read the
   module's compile error, then reload. Declaring a new event field must
   be done on both the compiler-side and window-side type.
4. **Force a full document reload after a rescan.** Navigating to the same
   hash route may not remount the SPA; a rescan refreshes registries via
   the `ca:shell-registry-changed` event, not a reload of already mounted
   stores.
5. **Missing module tools.** Tools register only from `loaded` modules;
   confirm the module is loaded and the tool name matches
   `^[a-z][a-z0-9_]*$` with a matching handler. A held gated tool is not
   missing — it waits in Approvals (`GET /api/holds`). A throwing handler
   is recorded as a tool error in the trail and the turn survives.
6. **Agent shell actions appear to do nothing.** `shell_list`,
   `shell_open_app`, and `shell_run_command` validate against the loaded
   app/command registry and deliver through the in-memory
   `/api/shell/intents` queue. With no connected window polling, the tool
   says it validated the action without delivery; an undeclared or
   disabled command refuses. Call a fresh turn after reconnecting a
   window.
7. **Failed widget or pane.** Use the named surface and its reason text:
   check that the owning module is loaded, the fragment path is
   `ext/widgets/<id>.html`, the panel store exports `createStore`, and the
   store compiles. A missing module shows the `Widget unavailable`
   placeholder; the layout placement is intentionally preserved.

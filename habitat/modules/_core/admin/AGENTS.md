# Admin — module notes

## Purpose

The deliberately stable troubleshooting interface, in v1's spirit: when
something is wrong, this surface still works. It is editable product
source under `L1/modules/_core/admin`, with no server half, no tools,
and no hooks. It reads the record and writes module removal plus the
System layer controls: status, release/local diffs, Apply on next
start, defer, per-module Take shipped, Reset to accepted, whole-product
restore, and product bundle export. Recovery mode labels itself here.
(Provider key and test calls live in Settings since Phase 3.)

## Surfaces

- View sections (v1's tab set, Fidelity Step 6): **Dashboard** (the
  launch surface: the firmware info card + big doors to the agent page,
  Files, Time Travel, Modules, and Leave), **Status** (engine, provider,
  module counts), **Sessions** (the dedicated chat-sessions inspector in
  a split layout: history with FULL message bodies + the session's
  trail records), **Modules** (search, layer filter, refresh; per-module
  layer chips, the layer record's last-commit line for writable
  modules, load errors/warnings/tools/hooks, fork provenance for
  forked modules (0.81.0), and Remove for writable-layer modules), **System** (L1 product release state, diffs, Apply on next start, defer,
per-module Take shipped/reset, whole-product restore, export; the
runtime banner appears in explicit recovery), **Diagnostics** (v1's diagnostics page
  over the trail: stat cards — turns in view / stalled / holds / log
  records — an outcome filter, a tool/model search, a record-count
  selector, and per-turn rows with outcome badges, duration,
  iterations, tool calls and token totals; a started record with no
  finished pair is badged STALLED — NO FINISH RECORD; the step chain
  expands per row. Renamed from Trail in Parity Batch 13; the tab
  deep-links as `#/m/_core/admin?tab=Diagnostics`, which is where
  the Panels chip points).
- Seams opened: none. Contributions made: none.
- Recorded deviations from v1's admin: no split-pane shell with a live
  app iframe (the module frame is 2.0's shell; the split form survives
  in Sessions), no `_admin` group warning (single-user — no group
  model), Files/Time Travel are launch doors rather than embedded tabs,
  no Open-repository action (modules carry no repo URL; the git line
  carries the context), and no Agent tab (D-F-5: Settings owns
  provider/model; there is no second chat surface).

- Modules rescan (0.109.0): a successful rescan dispatches the window
  event `ca:shell-registry-changed`, which the Dock and Settings host
  listen to so new/removed apps, Settings pages, commands, and status
  entries appear without reloading the page. Keep this event emission
  when editing the rescan path.

- Presentation & Integration (0.113.0): private/writable module cards
  offer a panel backed by `GET/POST
  /api/admin/modules/:author/:name/presentation` that toggles only the
  manifest presentation flags (`shell.app`, `shell.launcher`, and
  `visible`/`enabled` on already-declared commands), validates before
  writing, versions the private change through `module.yaml` only, and
  leaves source files/module data untouched. Shipped `_core` modules
  show a note pointing to Admin → System / gated `system_edit` instead;
  the panel is inline, keyboard accessible (labels, aria-expanded on the
  opener, focus-visible), and dispatches `ca:shell-registry-changed`
  after a save.

- 0.122.0 promotion slice: **System** now lists local product commits since the accepted release
  (hash, subject, changed product areas) and offers **View local changes**; **Modules** and
  **System** mark shipped modules touched by local product commits **Locally modified**.
  Export bundles now carry `refs/ca2/seeded` alongside `refs/heads/live` for the host
  `habitat/drills/promote-product-export.sh` drill, which validates the base trees against
  `main`, applies product paths under `habitat/` on a new branch from `main`, bumps the
  Dockerfile version, and commits once (never pushes/merges/deploys).
- Presentation & Integration polish (0.114.0): module cards now render
  capability badges (App, Settings, Widgets, Commands, Context, Service)
  from live `ModuleInfo`. The presentation panel adds an **Add capability**
  section backed by `{ add: 'settings-pane' | 'widget' | 'command' |
  'background' }` on the same route; adds generate only missing files
  (`settings-pane.html`/`.ts`, `ext/widgets/card.html` + `panel.ts`,
  `server.ts` + safe tool, or `open` command + `app` menu for a module with
  a view), validate the candidate manifest before writing, refuse overwrites
  (409), missing views (400), and shipped `_core` (403), version all new
  files + `module.yaml`, rescan, and reopen the panel refreshed. Inline
  `role="alert"` errors and disabled buttons with reason text cover
  unavailable adds. Never delete or overwrite existing source/declarations
  or private data from this panel.

## Rules for editors

- All record content renders through `textContent`. Never innerHTML a
  string that came from a record, a session, or the trail — this surface
  inspects untrusted-by-construction content.
- Keep it dependency-free and boring. Stability is the feature.
- **OS-fit (0.119.0):** `shell.commands` declares `open`, `modules`
  (`?tab=Modules`), `status` (`?tab=Status`) and `refresh`
  (`admin.refresh` re-renders the current tab); `shell.menus` adds the
  Admin menu and `shell.context` declares the `admin` provider naming
  the current tab with open/refresh actions; cleared on unmount. The
  store listens to `hashchange` so Admin's active-menu route commands
  (`open`, `modules`, `status`) switch tabs without remounting, with a
  case-insensitive-tab lookup.
- Accessibility (0.115.0, OS-4): tab buttons carry `role="tab"`,
  `aria-label`, `title`, `aria-controls="admin-body"`, `id="admin-tab-<lowercase>"`,
  `aria-selected`, and roving `tabIndex`; the tablist has
  `aria-label="Admin sections"`, and `#admin-body` is
  `role="tabpanel"` labelled by the active tab. ArrowLeft/ArrowRight/
  Home/End move and activate tabs and move focus. Icon-only tabs stay
  compact but are never nameless.

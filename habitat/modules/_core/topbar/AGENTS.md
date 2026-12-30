# Top Bar — module notes

## Purpose

The OS-style top bar, as a module (0.82.0; generated Applications menu
0.108.0). Before 0.82.0 the bar was hard-coded in the window shell
(`renderShell()` + the shell stylesheet); now the shell offers one
mount point — the `shell-bar` seam in the header — and this module owns
everything the bar is: structure, styling, generated Applications menu,
status cluster, holds badge.

## What it owns

- `ext/html/shell-bar/topbar.html` — the bar fragment; its root is
  the `.menu-bar.topbar` element and carries
  `data-panel-store="store.ts"`.
- `store.ts` — the holds badge (polls `/api/holds` via the brokered
  API every 2500 ms, the cadence the shell used; the button appears
  only while holds exist and routes to the approvals module), the
  Constellation menu (generated from the module's `shell.commands` /
  `shell.menus` declarations through `host.shell`), the generated
  Applications dropdown (from `host.shell.listApps()`, alphabetical),
  status cluster entries (`shell.status` through `host.shell`), and the
  Logout button. It never hard-codes links or scans manifests;
  sign-out itself is the shell's: the store dispatches a `ca:sign-out`
  DOM event and the shell clears the token and shows the sign-in screen.
- `style.css` — the full-width strip, Applications dropdown, legacy
  bar-context `.frame-link` styling (active treatment from 0.115.0),
  status cluster, and space-open rule.

## Seams it hosts

Inside the fragment: `frame-menu` (legacy visual fragment slot; the
generated **Applications** menu replaced core app anchors), `bar_start`
(route furniture: spaces' New Space + header cluster,
dashboard-welcome's toggle), and the general-purpose `topbar-left`,
`topbar-center`, `topbar-right` for any module's small bar contributions
(fragments with `data-order`, optionally `data-panel-store` for
behavior/data).

## Contracts to keep

- The root keeps the **`.menu-bar`** class and the **`.bar-start`**
  region keeps its name: since 0.109.0 `_core/spaces/header.ts` calls
  `host.shell.setSpaceOpen(true/false)` and this module subscribes
  through `host.shell.onSpaceOpen()`; the space-open rule (only
  `.spaces-header-cluster` shows in bar_start while a space is open)
  lives in this module's stylesheet. Menu Bar space/overview commands
  are declared in `module.yaml` (`open-spaces`,
  `open-spaces-overview`), not hard-coded in the fragment. From 0.112.0
  the Constellation menu also carries the shared Agent vocabulary
  `open-agent` (route `#/m/_core/agent`) and `open-agent-beside` (event
  `agent.open-beside`, delivered to the mounted Agent store which calls
  `host.shell.openApp(..., { mode: 'beside' })`).
- `--router-shell-start-clearance` is defined in the SHELL
  stylesheet, not here — the L1 dashboard fork's layout math reads
  it. If the bar's height changes, update the variable's value there;
  never rename or remove it.
- Fragments render through the module's own brokered API only — no
  shell imports. The bar must stay boring: no state beyond the badge.
- Frame-menu links (OS-7, 0.115.0): `syncFrameLinks()` runs on mount,
  on active-app changes, and on hashchange, marking `.frame-link` anchors
  whose href matches the active app route or ends with the app id with
  `aria-current="page"`; CSS gives matching hover/active/focus treatment.
  This fixes the Models link's dead affordance while keeping it a direct
  link without a dropdown caret. Active treatment uses background +
  outline (never box-shadow: the shell's global shadowless rule removes
  box-shadow everywhere).

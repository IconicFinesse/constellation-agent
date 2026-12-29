# Top Bar — module notes

## Purpose

The OS-style top bar, as a module (0.82.0). Before 0.82.0 the bar was
hard-coded in the window shell (`renderShell()` + the shell
stylesheet); now the shell offers one mount point — the `shell-bar`
seam in the header — and this module owns everything the bar is:
structure, styling, menus, status cluster, holds badge.

## What it owns

- `ext/html/shell-bar/topbar.html` — the bar fragment; its root is
  the `.menu-bar.topbar` element and carries
  `data-panel-store="store.ts"`.
- `store.ts` — the holds badge (polls `/api/holds` via the brokered
  API every 2500 ms, the cadence the shell used; the button appears
  only while holds exist and routes to the approvals module) and the
  Logout button. Sign-out itself is the shell's: the store dispatches
  a `ca:sign-out` DOM event and the shell clears the token and shows
  the sign-in screen.
- `style.css` — the full-width strip, the bar-context `.frame-link`
  styling, the status cluster, and the space-open rule.

## Seams it hosts

Inside the fragment: `frame-menu` (the menu row — contributions from
_core/menu and friends, plain anchors), `bar_start` (route furniture:
spaces' New Space + header cluster, dashboard-welcome's toggle), and
the general-purpose `topbar-left`, `topbar-center`, `topbar-right`
for any module's small bar contributions (fragments with
`data-order`, optionally `data-panel-store` for behavior/data).

## Contracts to keep

- The root keeps the **`.menu-bar`** class and the **`.bar-start`**
  region keeps its name: `_core/spaces/header.ts` finds the bar via
  `closest('.menu-bar')` and toggles `.space-open` on it; the
  space-open rule (only `.spaces-header-cluster` shows in bar_start
  while a space is open) lives in this module's stylesheet.
- `--router-shell-start-clearance` is defined in the SHELL
  stylesheet, not here — the L1 dashboard fork's layout math reads
  it. If the bar's height changes, update the variable's value there;
  never rename or remove it.
- Fragments render through the module's own brokered API only — no
  shell imports. The bar must stay boring: no state beyond the badge.

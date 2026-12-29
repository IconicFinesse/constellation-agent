# Dashboard — module notes

## Purpose

The home surface: the **homepage**. Since the Dashboard Makeover
(2026-12-17) it is a grid of tiles placed by the user's layout
record — not a composition of seams, and **not a space**: it is
built over time, changed deliberately, and has no delete verb
anywhere. The design package and build plan live in the goal files
(`ca-2.0-dashboard-makeover-design-2026-12-17.md`,
`ca-2.0-dashboard-makeover-build-plan-2026-12-17.md`); the in-app
document is the documentation module's *The Dashboard*.

## How it works now (Makeover Steps 3+5)

- `store.ts` fetches `GET /api/dashboard/layout` (the record +
  the tile registry) and renders one `.dash-tile` cell per
  placement; the fragment composes into an inner `.dash-tile-body`
  element carrying `data-tile="<author>/<name>:<tileId>"`, and
  `host.composeTiles` fills it from the owner's `ext/tiles/<id>.html`
  (panel stores mount as usual). Composition NEVER targets the cell
  itself — edit mode's tools bar lives on the cell and would be
  wiped by `replaceChildren`.
- The grid is 4 columns, dense flow, spans 1/2/4. Hidden placements
  are skipped in view mode; an unregistered type renders a named
  placeholder (the placement stays in the record).
- **Edit mode** (Customize): a working copy of the layout; drag
  reorder (HTML5 DnD armed by the handle), span cycle (only when
  the type declares more than one span), hide/show, remove, and an
  add-tile picker (registered types not yet placed — one placement
  per type, enforced server-side too). Save PUTs the record (one
  versioning commit); Cancel discards. Restore starter is a
  confirmed POST to `/api/dashboard/layout/restore-starter` —
  itself a commit Time Travel can undo.
- The welcome tile's dismiss/restore speaks `ca2-welcome-changed`;
  the store re-reads the layout and re-renders on it (view mode
  only).
- Chrome visibility uses the `hidden` attribute — the sheet carries
  explicit `[hidden]` display guards (an author `display: flex`
  silently overrides the UA rule; the 0.72.0 round caught that).

## History: the seam composition (Fidelity Step 4 → Makeover)

Before the makeover the dashboard was v1's three sections (Welcome →
Spaces → Panels in a centered 56rem column) over the `dashboard-main`
panel stack. The four seams (`dashboard-start`, `dashboard-spaces`,
`dashboard-panels`, `dashboard-main`) are retired; every contributor
re-registered its fragment as a tile. The 15em overscroll tail
survived — the last tile still never sits flush under the citizen.

## Contracts

- The dashboard has **no status line of its own**. Engine version and
  module counts live in Admin (D-F-7); a landing that reports on
  itself is developer furniture, not home. (Tile content is the
  contributing modules' business, as before.)
- The layout record's rules (registry validation, one-per-type,
  seed-once starter, versioned writes) live server-side in
  `backend/src/dashboard.ts` — this module renders and edits, it
  does not adjudicate.

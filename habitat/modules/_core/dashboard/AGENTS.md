# Dashboard — module notes

> **Product source** — this module's live fork is now part of the
> shipped `_core/dashboard` baseline. It is edited in place at
> `L1/modules/_core/dashboard/` through validated product changesets,
> not forked or shadowed in private state. The sections below remain
> its current contract; L0 is read-only recovery.
>
> **Shell presentation (0.108.0):** explicit `shell: {version: 1,
> app: true, launcher: false}` keeps Dashboard as the protected home and
> active application identity without listing it in the generated
> Applications menu. Its landing behavior is unchanged.
>
> **Desktop + version-2 layout (0.110.0):** the module's visible title is
> **Desktop** (`_core/dashboard` route and `dashboard/layout.json` record
> unchanged). The manifest declares no widgets itself; it hosts the
> version-2 layout (widget placements with stable instance ids, per-instance
> config, responsive spans, pinned app shortcuts), migrates legacy v1
> records explicitly on first read (preserving order/spans/hidden; Time
> Travel keeps the old state), and presents the widget library/picker plus
> companion-app navigation and named failure surfaces.

## Purpose

The protected **Desktop** (formerly the homepage / Dashboard). Since the
Dashboard Makeover (2026-12-17) it is a grid driven by the user's layout
record — not a composition of seams, and **not a space**: it is built over
time, changed deliberately, and has no delete verb anywhere. Since 0.110.0
the record is version-2 Desktop layout: widgets (multiple instances, stable
ids, per-instance config, companion apps), responsive spans, and pinned
application shortcuts. The design package and build plan live in the goal files
(`ca-2.0-dashboard-makeover-design-2026-12-17.md`,
`ca-2.0-dashboard-makeover-build-plan-2026-12-17.md`); the in-app
document is the documentation module's *The Dashboard*.

## How it works now (Makeover Steps 3+5)

- `store.ts` fetches `GET /api/dashboard/layout` (the v2 record +
  the widget registry) and renders one `.dash-tile` cell per
  placement; the fragment composes into an inner `.dash-tile-body`
  element carrying `data-tile="<author>/<name>:<widgetId>"`,
  `data-widget-instance`, per-instance config, title and companion-app
  attrs, and `host.composeTiles` fills it from the owner's
  `ext/widgets/<id>.html` (legacy `ext/tiles/<id>.html` fallback;
  panel stores mount with `host.widget` context). Composition NEVER
  targets the cell itself — edit mode's tools bar lives on the cell and
  would be wiped by `replaceChildren`.
- The grid is 4 columns, dense flow, spans 1/2/4 (responsive: 2 at
  ≤900px, 1 at ≤560px). Hidden placements are skipped in view mode; an
  unregistered type renders a named placeholder (the placement stays in
  the record); a failed fragment/store renders a named failure surface.
- **Edit mode** (Customize): a working copy of the layout; drag
  reorder (HTML5 DnD armed by the handle), duplicate (when `multiple !==
  false`), per-instance config panel, span cycle (only when the type
  declares more than one span), hide/show, remove, and a widget/app
  library picker (source, description, sizes, config count, failure
  reporting; multiple instances allowed when declared, single-instance
  types refused once placed — enforced server-side too). Save PUTs the
  record (one versioning commit); Cancel discards. Restore starter is a
  confirmed POST to `/api/dashboard/layout/restore-starter` — itself a
  commit Time Travel can undo. Pinned app shortcuts open through
  `host.shell.openApp`; companion widgets show Open app.
- A legacy v1 record is migrated explicitly on first read
  (`desktop migrate v1 -> v2` versioned write); future versions are
  refused and left untouched.
- The welcome widget's dismiss/restore speaks `ca2-welcome-changed`;
  the store re-reads the layout and re-renders on it.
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
**Retired in the L1 fork** (see below).

## Contracts

- The dashboard has **no status line of its own**. Engine version and
  module counts live in Admin (D-F-7); a landing that reports on
  itself is developer furniture, not home. (Tile content is the
  contributing modules' business, as before.)
- The layout record's rules (registry/config/app validation,
  single-instance enforcement, seed-once starter, explicit v1→v2
  migration, versioned writes) live server-side in
  `backend/src/dashboard.ts` — this module renders and edits, it
  does not adjudicate.

## L1 fork — what changed (2026-12-19)

Brauk: remove the extra vertical height that added scroll to the
dashboard; make the dashboard's position and size static; let the
usable space reach the full window width left/right without
interfering with the top bar. Changes are CSS + view only
(`store.ts` untouched):

- **Static, viewport-fit canvas.** `.dashboard-root` keeps the full window
  width (`width: 100vw; margin-left: calc(50% - 50vw)` — the `.stage-bleed`
  recipe) and a fixed height of `100dvh − --router-shell-start-clearance`,
  which starts immediately below the floating top bar, so it can never
  overlap it, and ends at the bottom of the viewport, so the page itself
  never scrolls. `.dashboard-root` is a flex column, `.dashboard-shell`
  flexes inside it, and `.dash-grid` fills the remaining height, taking
  `overflow-y: auto` so tall layouts scroll *inside* the grid, not the page.
  `.dashboard-root` keeps `margin-bottom: -48px`; the harness's shell
  (`.router-stage-inner`) adds `padding-bottom: 48px`, and if that value ever
  changes, this negation must follow it.
- **Full-width usable space.** `.dashboard-shell` no longer caps at
  `76rem`; it is `width: 100%` with the root's small edge gutters
  (`clamp(12px, 1.4vw, 20px)`).
- **Overscroll tail retired.** `.dashboard-end-overscroll` (the 15em
  spacer) is removed from `view.html` and its CSS rule deleted. It was
  the main source of the page scroll.
- **Dock clearance (0.110.0).** `.dashboard-root` height is
  `100dvh − --router-shell-start-clearance − --os-dock-clearance` and it no
  longer uses the old `margin-bottom: -48px`; `.router-stage-inner` reserves
  `--os-dock-clearance` at the bottom, so the Desktop ends above the Dock and
  the document stays one viewport tall.
- **Edit-mode grid padding.** `.dash-grid` carries `padding: 4px` so the
  4px `outline-offset` edit outlines aren't clipped by the grid's new
  `overflow-y: auto`.
- **0.120.0 Customize clearance (2026-12-31):** `.dash-tile` is
  `position: relative` with `min-width: 0`; while `dash-editing` is set,
  `.dash-open-app` is hidden so the Open-app pill can never sit over
  Desktop Customize.
- **0.121.1 layout fill (2026-12-31):** the shell writes measured
  `--os-bar-inset` / `--os-dock-inset`; the root takes `max-width: 100vw`
  (the shell's `.module-stage > *` 100% cap had clamped it to the 84rem
  column and left the right edge empty), spans `100dvh − bar inset − dock
  inset`, and cancels the stage's reserved bands with top/bottom margins
  so the document stays one viewport tall. The grid scrolls internally.

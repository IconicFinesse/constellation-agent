# Dashboard — module notes

## Purpose

The home surface (v1's dashboard, ported): a thin shell of seams. If
the dashboard grows its own features, that's the smell: panels belong
to the modules that own the underlying thing.

## Composition (Fidelity Step 4)

v1's three sections, in order, inside one centered 56rem column:

- `dashboard-start` — the head of the landing (the Welcome panel).
- **Spaces** — a `.dashboard-section-title` over the `dashboard-spaces`
  seam (the Spaces module's card-grid launcher).
- **Panels** — a `.dashboard-section-title` over the `dashboard-panels`
  seam (the Panels module's chip row).
- `dashboard-main` — module panels stack below the three sections, in
  `data-order`. This seam is 2.0's extension of v1's dashboard: user
  modules (Memory Atlas, Starlog, Starforge, Scratchpad) live here.
- A 15em overscroll tail ends the view, so the last panel never sits
  flush under the floating citizen.

Section titles are the window kit's `.dashboard-section-title` (v1's
shared chrome — launchers don't recreate it).

## Contracts

- The dashboard has **no store and no status line**. Engine version and
  module counts live in Admin (D-F-7); a landing that reports on itself
  is developer furniture, not home.
- The view owns layout only: the column, the stack gaps, the section
  order, the tail. Everything inside the seams belongs to the
  contributing module.

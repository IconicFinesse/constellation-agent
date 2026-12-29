# The Dashboard

The dashboard is the **homepage** — and it is not a space. Spaces are
disposable canvases; the homepage is built over time, changed
deliberately, and treated with higher importance. It borrows the
spaces machinery (data-driven layout, edit verbs, agent tools) but
keeps its own route (`#/`), its own record, and protections spaces
don't have:

- There is **no delete verb for it anywhere** — not in the UI, not in
  the agent tools, not in the API.
- Its layout lives in its own private home, `L2/dashboard/layout.json`
  (a versioned tree), never inside the spaces tree. Defaults come from
  product source `L1/starter/dashboard/layout.json`.
  Deleting every space leaves the homepage untouched.
- Agent edits are **gated**; the user's edits happen in an explicit
  edit mode. Nothing rearranges the homepage casually.

## Tiles

The homepage is a grid of **tiles**. A tile type is a fragment a
module offers: declared in the module's manifest (`tiles:` — id,
title, icon, and the spans it allows: 1, 2, or 4 grid columns) with
its fragment at `ext/tiles/<id>.html` in the module. The fragment's
root may carry `data-panel-store`, exactly like a seam panel, and its
store mounts with the module's brokered API. Any module — shipped L1
product source or private L2 — can offer tiles; a user module's tile is a peer of
a core module's.

The canvas packs tiles into a four-column grid with dense flow.
There are no horizontal scrollers and no stacked full-width sections
stranding dead space — the two structural complaints about the old
dashboard, answered by the grid itself.

## The layout record

`dashboard/layout.json` holds an ordered list of placements:
`{ instance, type, span, hidden? }`, where `type` is
`<author>/<name>:<tileId>`. Rules, enforced server-side on every
write: the type must be registered, the span must be one the type
declares, instance ids are unique, and a type may be placed **at
most once**. A tile whose module disappears renders as a named
placeholder — never a hole — and its placement stays in the record.

The **starter layout** lives in product source at
`L1/starter/dashboard/layout.json`. It is seeded once, when a habitat
has no private layout yet. After that the record belongs to the user:
no upgrade ever rewrites it. Editing the product starter changes the
default for future private layouts, never an existing one. The
dashboard's *Restore starter* copies the active product starter into
the private record as an ordinary versioned write. Every write — the
user's Save, an agent tool, a restore — is a private versioning commit,
so Time Travel holds the homepage's whole history and can undo it.

## Editing

**Customize** (on the dashboard) opens edit mode: drag tiles to
reorder, cycle spans, hide or show, remove, and add tiles from a
picker of registered types not yet placed. Changes accumulate in a
working copy — **Save** writes the record, **Cancel** discards it.
The Welcome tile is special only in one way: the shell header's eye
toggle and the tile's own dismiss button set its `hidden` flag in
the layout, so the familiar verb survived the rebuild.

## Agent tools

- `dashboard_get` (safe) — the layout and the tile registry.
- `dashboard_add_tile`, `dashboard_remove_tile`,
  `dashboard_move_tile`, `dashboard_set_span` — all **gated**, all
  validated against the registry. "Build me a dashboard for X" is a
  conversation, executed through the consent gate and the trail like
  everything else.

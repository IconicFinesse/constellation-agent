# The Desktop

The Desktop (route `#/`, module `_core/dashboard`) is the **protected home** —
and it is not a space. Spaces are disposable canvases; the Desktop is built
over time, changed deliberately, and treated with higher importance. It keeps
its own route, its own record, and protections spaces don't have:

- There is **no delete verb for it anywhere** — not in the UI, not in the
  agent tools, not in the API.
- Its layout lives in its own private home, `L2/dashboard/layout.json`
  (a versioned tree), never inside the spaces tree. Defaults come from
  product source `L1/starter/dashboard/layout.json`. Deleting every space
  leaves the Desktop untouched.
- Agent edits are **gated**; user edits happen in an explicit edit mode.

## Widgets

The Desktop is a responsive grid of **widgets** and **pinned application
shortcuts**. A widget type is a fragment a module offers: declared in the
module's manifest under `widgets:` — `id`, `title`, optional `description`,
`icon`, allowed `spans` (1, 2, or 4 grid columns), `multiple` (whether more
than one instance may be placed, default true), optional `companion` (default
true when the module is an application, so the widget offers an **Open app**
control), and optional `config` fields (`text`, `textarea`, `toggle`,
`select`, `number`, each with a key, label, optional default/options/
placeholder/description).

The fragment lives at `ext/widgets/<id>.html`. A legacy `tiles:` declaration
and `ext/tiles/<id>.html` fragment remain readable for older private modules
and normalize to the widget contract. The fragment's root may carry
`data-panel-store`, exactly like a seam panel; its store mounts with the
module's brokered API plus `host.widget` (`instanceId`, `config`, `ownerApp`,
`kind`), which is how two placements of one widget type render and persist
per-instance configuration independently without sharing state. Every shipped
core provider was migrated to `widgets:` and `ext/widgets/` in 0.110.0.

The canvas packs widgets into a four-column grid with dense flow. There are
no horizontal scrollers; spans collapse responsively (2 columns at ≤900px,
1 column at ≤560px).

The Desktop is a viewport-fit surface: it spans the full window width and
fills the band between the Menu Bar and the Dock. The shell measures both
bars (`--os-bar-inset`, `--os-dock-inset`), so the Desktop follows their
real heights — the top bar's actual bottom and the Dock's actual top,
including a wrapping or taller Dock — and its grid scrolls internally
instead of the page (0.121.1).

A widget whose module disappears renders as a named placeholder (`Widget
unavailable`) and its placement stays in the record. A widget whose fragment
or store fails becomes a **named failed surface** (`Widget failed: <title>`
with the reason beside it) and cannot break its siblings. Re-rendering retires
stale panel stores first, so repeated move/resize/configure/open/close cycles
leave no duplicate polling, listeners, or stores. Private modules can edit presentation flags (`shell.app`, `shell.launcher`, declared-command `visible`/`enabled`) and add capabilities (Settings pane, widget, menu & command, background service) non-destructively in Admin → Modules; shipped widgets are changed in L1 through `system_edit`.

## The layout record (version 2)

`dashboard/layout.json` is schema version 2:

```json
{
  "version": 2,
  "widgets": [
    { "instance": "reference", "type": "_core/reference:reference", "span": 2, "config": { "label": "Left" } },
    { "instance": "reference-2", "type": "_core/reference:reference", "span": 1, "config": { "label": "Right" } }
  ],
  "shortcuts": [
    { "id": "core-settings", "app": "_core/settings", "pinned": true }
  ]
}
```

Rules, enforced server-side on every write: `version` is 2; widget types must
be registered; spans must be declared; instance/shortcut ids are unique across
the layout; `multiple: false` widgets refuse a second placement; per-instance
`config` keys and types must match the declaration; shortcut apps must be
loaded applications. There is no DELETE operation.

The **starter layout** lives in product source at
`L1/starter/dashboard/layout.json` (version 2). It is seeded once, when a
habitat has no private layout yet. After that the record belongs to the user:
no upgrade rewrites it. Editing the product starter changes the default for
future private layouts, never an existing one. *Restore starter* copies the
active product starter into the private record as an ordinary versioned write.

A legacy version-1 Dashboard record (`{version: 1, tiles: [...]}`) is migrated
explicitly the first time it is read: instance ids, types, spans, hidden
state and ordering are preserved exactly, and `shortcuts` starts empty. The
migration is a versioned write (`desktop migrate v1 -> v2`), so Time Travel
retains the prior v1 record. Records with a version newer than 2 are refused
and left untouched. See [Migration and Troubleshooting](docs/migration-and-troubleshooting.md)
for the rollback path.

## Editing

**Customize** opens edit mode: drag handles reorder widgets, cycle spans,
hide/show, duplicate (when the widget allows multiple instances), configure
per-instance fields, hide/show or remove, and add widgets or application
shortcuts from the library. The library shows each widget's source module,
description, allowed sizes, multi-instance status, and config field count;
failed widgets report in place on the Desktop. Changes accumulate in a working
copy — **Save** writes the record, **Cancel** discards it. Pinned shortcuts
render as compact app buttons; pin/unpin and remove live in edit mode. Companion
widgets also carry an **Open app** control that opens the owning application.

The Welcome widget's dismiss/restore sets its `hidden` flag in the layout, so
the familiar verb survives the rebuild.

## Agent tools

- `dashboard_get` (safe) — layout, widget registry (with description, spans,
  config schema, companion/app), and loaded applications.
- `dashboard_add_tile`, `dashboard_remove_tile`, `dashboard_move_tile`,
  `dashboard_set_span`, `dashboard_configure_tile` — **gated**, validated
  against the registry and config schema; multiple instances work when the
  widget declares `multiple: true`.
- `dashboard_add_shortcut`, `dashboard_remove_shortcut`,
  `dashboard_set_shortcut_pinned` — **gated**, validated against loaded
  applications.

The existing `dashboard_*` names remain the migrated equivalents for earlier
agent calls; every mutation still goes through the consent gate and trail.

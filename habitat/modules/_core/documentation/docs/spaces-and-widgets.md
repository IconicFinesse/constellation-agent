# Spaces and Widgets

A **space** is a folder in the private layer (L2): `spaces/<id>/` holding
a `space.yaml` and a `widgets/` folder. Spaces are data, not modules —
the Spaces module renders them; any module can contribute to them
only through the spaces API.

## Surface model (schema v2, Constellation OS Item 4)

`space.yaml` carries `version: 2`. Each placed item is a **surface
instance** with a stable `instance` id, an `owner` (`space` for a
native `widgets/<id>` file, or a loaded module id `<author>/<name>`),
and a `kind`:

- `space-native-widget` — a widget file in this Space; `instance` is the
  widget id.
- `module-widget` — a fragment declared by a module's `widgets:`
  (`owner` + `widgetId`). Singleton widgets (`multiple: false`) can
  appear once per Space; multi widgets take distinct instance ids.
- `app` — a full application module's routed view hosted inside the
  Space with the same owner API/URLs/CSS, its own store instance and a
  per-instance `host.surface` context. Apps declare `instances: multi`
  (default) or `instances: singleton` in `module.yaml`; singletons
  refuse a second placement in the same Space.

A surface may carry optional `presentation` (`title`, `minimized`),
`config` (validated JSON object, 16 KB cap), and per-mode `placement`:
`canvas` (`position`, `size`, `minimized`), `focus` (`order`), `tiling`
(`slot`, `span` 1–4). The Space also stores its `mode`
(`canvas` | `focus` | `tiling`) and `focused` surface instance.

Legacy schema-v1 records (`widget_order` + `layout` only) read as v2
**Canvas** mode without moving cards or rewriting the file on read; the
first write migrates the record to v2 while preserving every Canvas
placement. Records newer than the supported schema are refused untouched
(never downgraded). Import/export and duplication understand old and new
records; a future-version archive is refused before any file is written.
See [Migration and Troubleshooting](docs/migration-and-troubleshooting.md)
for upgrade and rollback steps.

## Modes

- **Canvas** — the existing camera canvas and v1 layout engine, unchanged
  (4.6rem square cells, 1rem managed gap, first-fit + clamp).
- **Focus** — one focused surface at a time with a surface tab rail;
  focused-first order follows `focus.order`.
- **Tiling** — managed-grid panes over the same instances with gaps,
  `tiling.slot` ordering and optional span.
- Narrow/mobile viewports deliberately fall back to Focus (stacked), one
  column with the focused surface first.

Focus and Tiling share the same surface instances and never modify saved
Canvas placements. Hyprland-inspired details: an accent active-pane ring,
managed gaps, Alt/Cmd+Arrow focus movement across surfaces, Alt/Cmd+1–9
workspace switching, workspace selector, restrained 160–220 ms transitions
and a `prefers-reduced-motion` fallback. Desktop is the protected home and
is listed in the Spaces overview without a delete action. No floating
windows or floating-window persistence exist.

### Canvas keyboard controls (0.114.0)

On the Canvas, each widget card is focusable: **Ctrl+Arrow** (Cmd/Meta+Arrow
on macOS) moves the focused card one cell, bounded and collision-checked
against its neighbors. The resize handle is a focusable button: plain
**ArrowLeft/Right** changes width and **ArrowUp/Down** changes height by one
cell (clamped 1–24, collision-checked). Both paths persist through the same
gated `POST /api/spaces/:id/layout` path as pointer drags and are
Canvas-only; pointer behavior is unchanged. Focused cards and handles show
the shared `--os-focus-ring`. In the Agent, attached chat images are
focusable buttons opened with Enter or Space like a click.

## Widgets

- **YAML widgets** are declarative: `title`, `body`, optional `link`.
- **Code widgets** are TypeScript: a single file whose default export
  is built with `defineWidget` from `ca:host`. The definition mounts
  into the cell with `{host, spaceId, widgetId, instanceId}` and may
  return a cleanup function, which the canvas runs on re-render. A
  failing widget flags its own cell — it never breaks the canvas.
- **Module widgets** are reusable fragments declared under `widgets:` in
  a module's `module.yaml` (`ext/widgets/<id>.html`, per-instance
  `host.widget` context, optional config fields, spans and companion-app
  behavior). Placing one in a Space creates a `module-widget` surface
  owned by that module; Desktop uses the same declarations. The Module
  Contract and The Desktop carry the widget contract.

## Instructions

A space may carry `instructions`. When a chat turn runs with that
space open, the instructions join the turn's transient context — after
the stable prefix and the Spaces roster, noted in the trail as a hook
step, exactly once per turn. The Agent prefers the explicit shell Space
context (`host.shell.activeSpace()`); `localStorage ca2-space` remains
only a compatibility fallback. Instructions never enter the stable
prefix, so the prompt cache digest never moves for space content.

## Agent as a Space-aware partner (Item 5)

The full Agent app and the citizen share `ca2-agent-session` and the
settle events, so a Space opened from quick presence continues in the
same conversation. Space ownership stays with the Spaces module and the
shell's typed Space context: the Agent reads `host.shell.activeSpace()`
and never calls `setActiveSpace`; active-Space instructions stay on the
single engine path above. Opening the Agent beside the current app uses
the shell's beside pane (`openApp(id, { mode: 'beside' })`), not a
floating window and not any knowledge of the neighboring app. Context
summaries in the Agent strip come only from modules declaring
`shell.context` and publishing `host.shell.publishContext`; they carry
provenance and vanish when the provider clears or unmounts. Neighbor
private data is never exposed without that provider's own contract.

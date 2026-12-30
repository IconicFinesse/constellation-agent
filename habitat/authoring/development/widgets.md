# Widgets — the module contract in miniature

A space is a folder; a space-native widget is a file in its `widgets/`
folder. A module can also offer reusable widgets to the Desktop and Spaces
through its manifest (below). Two space-native forms:

- **Declarative (YAML)** — `widgets/<id>.yaml` with `title`, `body`,
  and optional `link`. No code. Right for text, notes, and links.
- **Code (TypeScript)** — `widgets/<id>.ts`, compiled by the same
  machinery as module stores (browser ESM, the `ca:host` surface) and
  mounted into its canvas cell.

## The code widget contract

```ts
import { defineWidget } from 'ca:host';

export default defineWidget({
  title: 'Clock',
  mount(el, ctx) {
    // el is your cell's body element. Render with plain DOM.
    // ctx.host.api is the brokered API (get/post/stream) — the only
    // door to the backend. ctx.host.shell is the OS shell service.
    // ctx.spaceId / ctx.widgetId / ctx.instanceId say where you are.
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer); // cleanup: ALWAYS return one
                                       // when you start anything.
  },
});
```

Rules that keep the canvas honest:

- **Default export only**, built with `defineWidget`. No default
  export (or no `mount`) renders as a flagged cell.
- **Imports**: `ca:host` and your own relative files (with `.js`
  extensions) — nothing else resolves.
- **Cleanup is part of the contract.** The canvas re-renders on every
  layout change; a widget that leaks a timer or listener leaks it
  repeatedly.
- **A failing widget flags its own cell** — it never breaks the
  canvas or its neighbors. Write widgets that fail soft anyway:
  catch your API errors and render a quiet line.
- **No truth in the widget.** State lives in files and backend
  records; a widget re-derives what it shows on every mount and on
  its own refresh rhythm.

## Module widgets (Desktop and Spaces)

A module declares a reusable widget in `module.yaml` under `widgets:`
(`id`, `title`, optional `description`/`icon`, `spans` ⊆ {1, 2, 4},
`multiple`, optional `companion`, and typed `config` fields). Its
fragment lives at `ext/widgets/<id>.html`; a legacy `tiles:` declaration
and `ext/tiles/<id>.html` remain readable aliases. The fragment root may
carry `data-panel-store="<file>.ts"`; that store mounts with the owning
module's brokered API plus `host.widget = { kind, instanceId, config,
ownerApp }`. Two placements of one widget type therefore keep independent
per-instance configuration and lifecycle. A companion widget (the default
for an application module) offers an **Open app** control. Failures are
named, isolated surfaces: `Widget failed: <title>` with the reason beside
it; siblings keep rendering and the placement stays in the layout record.
Desktop layout validation enforces declared spans, config keys/types, and
single-instance rules server-side.

## Layout

Positions and sizes for space-native widgets are Canvas placement tokens
in the space's `space.yaml` (`position: "col,row"`, `size: "colsxrows"`
or a preset name — `small` 4x2, `medium` 6x3, `large` 8x4, `tall` 4x5,
`full` 12x4). The canvas resolves overlaps with the layout engine; you
don't manage collisions in widget code. The legacy `layout:` map remains
the readable/writable alias for each surface's Canvas placement.

Schema v2 (Constellation OS Item 4) wraps every space-native widget,
module widget, and hosted app as a Space surface instance (`instance`,
`owner`, `kind`, optional `presentation`/`config`, and per-mode
`placement` for `canvas`, `focus`, `tiling`). `space.yaml` also carries
`mode` and `focused`. Focus and Tiling render the same instances without
changing saved Canvas placements, and narrow viewports fall back to
stacked Focus. Legacy v1 records read as Canvas without moving cards; the
first write migrates them to v2. Modules declare a `widgets:` entry in
`module.yaml` for a reusable module widget (`multiple: false` for
single-instance) and `instances: singleton` if their full app must not
appear twice in one Space; otherwise multiple instances are allowed and
each instance keeps its own `config` and surface context.

## Creating one

The **Widget** authoring preset (`module_scaffold` → **What are you
making?**) scaffolds a widget-only module: no app/view/store (`app: false`,
`launcher: false`), a declared Desktop/Space widget (`widgets:`,
`ext/widgets/card.html`, and `panel.ts` reading `host.widget.config`). For a
space-native widget, write the `.ts` or
`.yaml` file into the space's `widgets/` folder (through your file tools
— the write is versioned like everything in the writable layer), add it
to the space's layout via the spaces API or by editing `space.yaml`, and
it lights up on the next canvas render. A compile error shows in the
cell with the compiler's first line — fix and re-render.

## The canvas your widget lives on

The canvas is a camera over a centered logical grid (cells are square,
4.6rem, 1rem gaps; coordinates are signed and the origin is the
viewport's center). Your mount element is the card's net content box —
the card minus its control bar and padding — sized truthfully, with
its own scrolling (`overflow: auto`, scroll never chains to the
canvas). Measure `clientWidth/clientHeight` freely; they are real.
Widgets can be minimized from their control bar (the layout record
carries `minimized`; a minimized widget renders one row tall with its
body hidden — your cleanup is NOT called, so keep no assumption that
minimize unmounts you). Reload from the control bar remounts you:
cleanup runs, then mount runs again.

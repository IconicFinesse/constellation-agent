# Widgets — the module contract in miniature

A space is a folder; a widget is a file in its `widgets/` folder. Two
forms:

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
    // door to the backend. ctx.spaceId / ctx.widgetId say where you are.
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

## Layout

Positions and sizes are tokens in the space's `space.yaml` layout map
(`position: "col,row"`, `size: "colsxrows"` or a preset name —
`small` 4x2, `medium` 6x3, `large` 8x4, `tall` 4x5, `full` 12x4). The
canvas resolves overlaps with the layout engine; you don't manage
collisions in widget code.

## Creating one

Write the `.ts` file into the space's `widgets/` folder (through your
file tools — the write is versioned like everything in the writable
layer), add it to the space's layout via the spaces API or by editing
`space.yaml`, and it lights up on the next canvas render. A compile
error shows in the cell with the compiler's first line — fix and
re-render.

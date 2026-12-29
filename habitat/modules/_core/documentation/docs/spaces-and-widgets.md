# Spaces and Widgets

A **space** is a folder in the private layer (L2): `spaces/<id>/` holding
a `space.yaml` and a `widgets/` folder. Spaces are data, not modules —
the Spaces module renders them; any module can contribute to them
only through the spaces API.

## Layout

The canvas is a grid (72px rows, 10px gaps). Each widget has a
position (`"col,row"`, may be negative) and a size (`"colspan x
rowspan"`), stored in the space's `layout` map. Placement follows
v1's engine, ported faithfully: the anchor widget resolves first,
the rest first-fit around it. Preset sizes: small 4x2, medium 6x3,
large 8x4, tall 4x5, full 12x4.

## Widgets

- **YAML widgets** are declarative: `title`, `body`, optional `link`.
- **Code widgets** are TypeScript: a single file whose default export
  is built with `defineWidget` from `ca:host`. The definition mounts
  into the cell with `{host, spaceId, widgetId}` and may return a
  cleanup function, which the canvas runs on re-render. A failing
  widget flags its own cell — it never breaks the canvas.

## Instructions

A space may carry `instructions`. When a chat turn runs with that
space open, the instructions join the turn's transient context —
after the stable prefix, noted in the trail as a hook step. They
never enter the stable prefix, so the prompt cache digest never
moves for space content.

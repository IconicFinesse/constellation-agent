# <Module Name> — module notes

Preset: **widget** — an application plus a Desktop widget with per-instance
configuration.

## Purpose

A small launcher-visible app that also offers a configurable Desktop/Space
widget. It exists to show the `widgets:` declaration, `ext/widgets/` fragment
path, and `host.widget.config` panel store pattern.

## Surfaces

- View: `view.html` + `store.ts` — reports the module index and the number
  of widgets this module declares through `host.api.modules()`.
- Widget: `widgets` declares `card` (`spans: [1, 2]`, `multiple: true`,
  `config` fields `label` and `note`); fragment at `ext/widgets/card.html`
  carries `data-panel-store="panel.ts"`. `panel.ts` reads per-instance
  `host.widget.config` so two placements differ independently, and lists the
  module index through the brokered API.
- Seams opened: none.
- Contributions made: none.

## Tools

None — this preset is window-only (app + widget).

## Storage

No module storage. Widget configuration is per-instance context from
`host.widget.config`; the window half keeps no state of its own.

## Etiquette specific to this module

Never move the widget fragment out of `ext/widgets/<id>.html` or drop
`data-panel-store` from its root. Keep `panel.ts` at the module root so the
host can compile it as the panel store.

# <Module Name> — module notes

Preset: **widget** — a widget-only module with per-instance configuration
and no application surface.

## Purpose

A module that offers a configurable Desktop/Space widget without becoming
an app. `shell.app: false` and `shell.launcher: false` keep it out of the
Launcher and Applications menu; there is no view or app store. It shows the
`widgets:` declaration, `ext/widgets/` fragment path, and
`host.widget.config` panel store pattern.

## Surfaces

- Widget: `widgets` declares `card` (`spans: [1, 2]`, `multiple: true`,
  `config` fields `label` and `note`); fragment at `ext/widgets/card.html`
  carries `data-panel-store="panel.ts"`. `panel.ts` reads per-instance
  `host.widget.config` so two placements differ independently, and lists the
  module index through the brokered API.
- Seams opened: none.
- Contributions made: none.
- App/view: none by default. Add a view and presentation command through
  the module's manifest only if the module later needs one.

## Tools

None — this preset is widget-only.

## Storage

No module storage. Widget configuration is per-instance context from
`host.widget.config`; the panel store keeps no module state of its own.

## Etiquette specific to this module

Never move the widget fragment out of `ext/widgets/<id>.html` or drop
`data-panel-store` from its root. Keep `panel.ts` at the module root so the
host can compile it as the panel store.

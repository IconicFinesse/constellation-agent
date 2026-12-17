# Dashboard Welcome — module notes

The real port of v1's `dashboard_welcome` (Phase 3 Step 5, replacing
the 2B scaffold card): the panel at the head of the dashboard offering
one-click installs of the bundled demo spaces — Daily News, Crypto
Dashboard, Retro Arcade — with v1's titles, descriptions, icon colors,
and layouts. The dismiss preference is window-local
(`localStorage: ca2-welcome-hidden`), as v1's was a dashboard pref.

- `examples/` is v1's payload copied verbatim (each example's
  `space.yaml` + widget YAMLs), plus a generated `index.json` the
  panel reads through the module-file door.
- **Staging, stated plainly:** v1's example widgets are inline
  JavaScript *renderers* (weather, news feeds, Tetris, Minesweeper,
  Snake) written against v1's runtime. They do not port by copying.
  Installing a demo creates the space in v1's exact layout with each
  widget present as a YAML card naming the original and noting that
  its TypeScript port is future work. Porting a renderer means
  rewriting it as a code widget under the Step 3 SDK — a per-widget
  job, and a natural candidate for agent-authored work.
- Installs go through the spaces API only; an already-installed
  example just opens its space.

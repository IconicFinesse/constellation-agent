# Dashboard Welcome — module notes

The real port of v1's `dashboard_welcome` (Phase 3 Step 5, replacing
the 2B scaffold card): the panel at the head of the dashboard offering
one-click installs of the bundled demo spaces — Daily News, Crypto
Dashboard, Retro Arcade — with v1's titles, descriptions, icon colors,
and layouts.

- **Dismiss is config-backed (Fidelity Step 4).** The hidden preference
  lives in the core profile record (`welcomeHidden` in `profile.json`,
  via `GET/POST /api/profile`) — v1 kept it server-side in
  `~/config/dashboard.yaml`, and the localStorage version is retired.
  The restore control is this module's `bar_start` contribution
  (`toggle.ts`): it appears in the shell header's cluster only while
  the panel is hidden. Panel and toggle stay in sync through the
  record plus the `ca2-welcome-changed` window event.
- **Dashboard Makeover (2026-12-17) supersedes the mechanism above:**
  the panel is the **welcome widget** (`widgets: welcome`, description,
  spans [1, 2, 4], `multiple: false`; fragment at
  `ext/widgets/welcome.html`). Visibility is the Desktop layout's
  `hidden` flag — the canvas never instantiates a hidden placement, so
  `panel.ts` no longer reads the profile at all. The dismiss and the
  toggle both go through `setWelcomeHidden()` (GET the layout, flip the
  flag, PUT the v2 layout back preserving widgets and shortcuts; an
  absent placement is re-added at the head by the toggle with a unique
  instance id). `profile.welcomeHidden` is retired (the field lingers
  harmlessly in the record). The examples grid sizes to the widget via
  auto-fit minmax — viewport breakpoints clipped the demo labels at
  span 2.
- The panel's form is v1's: pill-grid examples (icon chip in the
  example's color, title only — descriptions ride the tooltip), the
  "Demo Spaces" section title, and the circular chrome dismiss. The
  example `icon` field rides `examples/index.json` alongside
  `iconColor` (it was dropped in the Phase 3 index generation and
  restored in Step 4).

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

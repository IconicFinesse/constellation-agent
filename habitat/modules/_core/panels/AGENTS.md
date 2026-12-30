# Panels — module notes

The dashboard's Panels row (Fidelity Step 4): v1's pill-chip launcher
for the app's standing surfaces, restored as its own module.

- **Entries are a table in `panel.ts`, not discovered manifests.** v1
  discovered chips from `ext/panels/*.yaml` files on other modules;
  2.0 modules declare no panel manifests, so the entries live here
  and a chip renders only while its target module is `loaded` in the
  index — the row never points at a dead surface. If module-declared
  panel entries ever become a contract, this table is what retires.
- **Nine of v1's ten live chips** (visual-parity pass, 2026-12-17):
  v1's row is five _core manifests plus the writable-layer modules'
  own (Constellation Atlas, Memory Atlas, Starforge, Starlog) and
  Diagnostics. Agent → `_core/agent` (the chat/citizen; 0.118.0 moved the old
  agent-page character reference into Settings → Agent), Constellation Atlas →
  `brauk/space-atlas`, Diagnostics → `_core/admin` (its Trail tab is
  the turn log), Files → `_core/file-explorer`, Memory Atlas →
  `brauk/memory-atlas`, Starforge → `brauk/starforge`, Starlog →
  `brauk/starlog`, Time Travel → `_core/time-travel`, User →
  `_core/settings`. **Local LLM is omitted deliberately:** v1's entry
  pointed at a local-model module; 2.0 is API-only by the admin's
  standing rule and has no such module. Recorded, not silent.
- **Density contract (v1's):** icon + label only. The description
  rides the chip's `title` tooltip and `aria-label`, never a second
  line — the row is a launcher, not a list of summaries.
- Chips are plain anchors to module routes; the module has no view,
  no server half, and no state.
- **Dashboard Makeover (2026-12-17):** this module is the **Launchpad
  widget** now (`widgets: launchpad`, description/icon, span 4,
  `multiple: true`; fragment moved from `ext/html/dashboard-panels/` to
  `ext/widgets/launchpad.html`). The chip row **wraps** inside the widget —
  v1's horizontal scroller is gone for good (the scrollbar was one of
  Brauk's two makeover complaints);
  `.dashboard-panels-launcher-scroll` no longer scrolls. The curated
  ENTRIES table + the loaded-module filter above remain how the chip set
  is decided.

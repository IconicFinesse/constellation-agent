# Admin — module notes

## Purpose

The deliberately stable troubleshooting interface, in v1's spirit: when
something is wrong, this is the surface that still works. Shipped in the
image (`_core`), read-only from the agent's layer, no server half, no
tools, no hooks. It reads the record and writes exactly one thing —
**module removal** (Fidelity Step 6) — through the core's admin
endpoint, two-stepped in the UI. (Provider key and test calls live in
Settings since Phase 3.)

## Surfaces

- View sections (v1's tab set, Fidelity Step 6): **Dashboard** (the
  launch surface: the firmware info card + big doors to the agent page,
  Files, Time Travel, Modules, and Leave), **Status** (engine, provider,
  module counts), **Sessions** (the dedicated chat-sessions inspector in
  a split layout: history with FULL message bodies + the session's
  trail records), **Modules** (search, layer filter, refresh; per-module
  layer chips, the layer record's last-commit line for writable
  modules, load errors/warnings/tools/hooks, fork provenance for
  forked modules (0.81.0), and Remove for writable-layer modules), **Diagnostics** (v1's diagnostics page
  over the trail: stat cards — turns in view / stalled / holds / log
  records — an outcome filter, a tool/model search, a record-count
  selector, and per-turn rows with outcome badges, duration,
  iterations, tool calls and token totals; a started record with no
  finished pair is badged STALLED — NO FINISH RECORD; the step chain
  expands per row. Renamed from Trail in Parity Batch 13; the tab
  deep-links as `#/m/_core/admin?tab=Diagnostics`, which is where
  the Panels chip points).
- Seams opened: none. Contributions made: none.
- Recorded deviations from v1's admin: no split-pane shell with a live
  app iframe (the module frame is 2.0's shell; the split form survives
  in Sessions), no `_admin` group warning (single-user — no group
  model), Files/Time Travel are launch doors rather than embedded tabs,
  no Open-repository action (modules carry no repo URL; the git line
  carries the context), and no Agent tab (D-F-5: Settings owns
  provider/model; there is no second chat surface).

## Rules for editors

- All record content renders through `textContent`. Never innerHTML a
  string that came from a record, a session, or the trail — this surface
  inspects untrusted-by-construction content.
- Keep it dependency-free and boring. Stability is the feature.

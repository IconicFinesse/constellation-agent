# _core/spaces — module notes

The spaces canvas. Spaces are data (folders in the private layer,
owned by the backend's SpacesStore); this module is their window.

- `layout.ts` is a faithful port of v1's `layout.js` + the size half of
  `widget-sdk-core.js` — same constants, coercion, first-fit placement,
  centered packing. Do not redesign it; if behavior must change, change
  it the way v1 would have and note it here.
- Layout lives in `space.yaml`'s `layout:` map (position/size tokens
  per widget), written through `POST /api/spaces/:id/layout`. The store
  always persists the engine-RESOLVED layout, so the file record
  matches the rendered canvas exactly.
- Step 2 scope: YAML widgets render (title/body/link); code widgets
  render as placeholders — the widget SDK (Step 3) gives them life.
  Resize is by size preset (the engine's own presets); drag is by the
  widget header with grid snapping on release.
- Opening a space records it in `localStorage` (`ca2-space`); the
  agent module reads that key and names the space in its chat turns,
  which is how the space's instructions reach the engine (Phase 3
  Step 1, D-3-3).

- **Dashboard launcher (Fidelity Step 4):** `panel.ts` is v1's card
  grid, contributed to the dashboard's `dashboard-spaces` seam — square
  glass cards, icon chips in each space's color, widget-name tag pills
  (from the space's own record; "Empty" when none), the updated date
  (the space folder's mtime, served as `updatedAt`), duplicate and
  delete in the card footer, and the Create card always first.
  Duplicate reads widget sources through the files door and rebuilds
  through the spaces API. **Thumbnails are not ported:** v1 cards could
  carry a saved thumbnail background; 2.0 spaces have no thumbnail data
  source, and the port doesn't fake one.
- **Header button (Fidelity Step 4):** `new-space.ts` is the module's
  `bar_start` contribution — v1's topbar_primary New Space button,
  always-available in the shell header's cluster, using the canvas's
  own create idiom and opening the new space.
- **Header placement (Parity Batch 11, 2026-12-17):** the space
  header cluster lives INSIDE the top pill as plain pill content —
  v1 has no second floating bar (Batch 4's floating bar under the
  pill covered the widgets' header row; superseded). While a space
  is open, `header.ts` puts `.space-open` on the menu bar and the
  window sheet stands the other bar_start fragments (New Space, the
  Welcome toggle) down, as v1's space pill does. The Add-widget pill
  floats at the canvas's bottom-RIGHT (the citizen dock owns the
  bottom-left).
- **Fidelity Step 5 — the camera canvas (2026-12-17):** the canvas is v1's camera again. Cards are absolutely-positioned frames from the centered coordinate system (origin = viewport center + camera offset; square 4.6rem cells, 1rem gap — `layout.ts`'s math finally drives the presentation it was ported for). Navigation: background-drag pan, wheel pan in both axes, camera clamped to the content range (v1's center-range rule, 1-cell minimum visible edge), initial framing centers content horizontally with its top under the shell bar + 0.5em. The view is canvas-only and full-bleed (`.stage-bleed`); spaces are deep-linkable (`#/m/_core/spaces?space=<id>` — the shell router tolerates the query; the store also keeps `ca2-space` in step for the agent). **The space's header lives in the header cluster** (`header.ts`, a `bar_start` contribution visible only on this route): Back, config toggle + popover (rename, icon/color via the new backend `setMeta`, instructions with debounce autosave), Share (copies the deep link), Rearrange (`buildCenteredFirstFitLayout`, called at last), Clear (two-step), Delete space (in the popover, two-step). Canvas and header coordinate through `SPACE_CHANGED_EVENT` (`events.ts`). **Cards**: glass control bar overlaying the top (reload / minimize-restore / close — close calls the widget DELETE endpoint; minimize persists `minimized` in the layout record, a backend field added this step and rendered through `getRenderedWidgetSize`), body padded under the bar, mount target = the net content box with its own scrolling. Drag is live (card follows the pointer, grid overlay on the canvas, edge-nudge pans the camera, FLIP on settle); resize is a free bottom-right handle (1–24 cells, live). **YAML widgets render their body as markdown** (module-local `markdown.ts`, the framework sentinel discipline; title = `name` ?? `title` ?? id). v1's arbitrary-JS YAML *renderer* functions do NOT port — that power is what code widgets are in 2.0; the declarative body/link subset is the YAML contract here. **Empty spaces** get v1's staged treatment (floating headline, example row: Clock / Recent turns presets carried in `presets/` and read via moduleFile, Quick note, Ask the agent; full sequence once per space per browser, later empties land on the final state). **Share scope note:** v1's share also offered ZIP export/import of a space; 2.0's Share copies the deep link. **The ZIP pair landed with Fidelity Step 7 (2026-12-17):** Export is a header button beside Share (the space folder zipped through the files door), and Import sits above the dashboard grid in `panel.ts` (a `.zip` becomes a new space via `POST /api/spaces/import`, id suffixed on collision). The starter-space seed is unchanged (production already has its home; the Big Bang template question is a Phase 6 migration topic, not a canvas one).

- **0.111.0 (2026-12-30):** Spaces are layout-independent application
  workspaces. `space.yaml` schema v2 stores surface instances
  (`instance`, `owner`, `kind` — `space-native-widget` / `module-widget` /
  `app`, optional `widgetId`, `config`, `presentation`, per-mode
  `placement`), plus `mode` (`canvas` / `focus` / `tiling`) and `focused`.
  Legacy v1 records read as Canvas without moving cards or rewriting on
  read; the first write migrates to v2; records newer than the supported
  version are refused untouched. Focus and Tiling render the same
  instances and never write Canvas placements; narrow viewports fall back
  to stacked Focus. App and module-widget surfaces mount through
  `host.shell.mountSurface` over the owner module's brokered API, with
  per-instance `host.widget`/`host.surface` context; multiple instances
  keep distinct config state (singleton module declarations refuse a
  second placement in one Space). The store publishes the active Space
  through typed shell context (`host.shell.setActiveSpace` /
  `activeSpace` / `onActiveSpace`), keeping `localStorage ca2-space` and
  deep links as compatibility fallbacks; the agent read path prefers the
  typed context and still injects Space instructions once in the existing
  context order. Workspace switching is Alt/Cmd+1–9, previous/next Space,
  and the Spaces overview (`?overview=1`) reached from the Menu Bar
  command `_core/topbar:open-spaces-overview` (`?overview=1` is canonical
  and kept in the hash across reload; closing restores the Space
  URL); Desktop is listed as protected with no delete action. No
  floating-window implementation or persistence exists.
- **0.114.0 keyboard on the Canvas:** each widget card is focusable
  (`tabIndex=0`, `role=group`, aria label/keyshortcuts/title);
  Ctrl+Arrow (Meta+Arrow on macOS) moves the focused card one cell on the
  Canvas, bounded and collision-checked against sibling resolved rects,
  then persists through `resolvedWith`/`persistLayout` (same gated layout
  write and versioning as pointer drags). The resize handle is a real
  button with accessible name; plain ArrowLeft/Right resize width and
  ArrowUp/Down resize height 1 cell (clamped 1–24, collision-checked,
  skipped when minimized). Both paths are Canvas-only and ignore modifiers
  they do not own so the global Alt+Arrow focus cycle still works. Focused
  cards/handles use `--os-focus-ring`; pointer `beginMove`/`beginResize`
  are unchanged. Blocked moves/resizes currently no-op silently rather
  than raising a toast.
- **OS-fit (0.119.0):** `shell.commands` declares `open`
  (`#/m/_core/spaces`), `overview` (`?overview=1`) and `refresh`
  (`spaces.refresh` event); `shell.menus` adds the Spaces menu and
  `shell.context` declares the `spaces` context provider with
  open/overview/refresh actions. The store publishes a concise summary of
  the open Space, its mode and surface count (or the overview count /
  empty state), re-reads on `spaces.refresh`, refreshes context after
  navigation/mutations and clears it on unmount.
- **0.109.0:** the space header no longer reaches into the Menu Bar DOM.
  `header.ts` calls `host.shell.setSpaceOpen(true/false)`; the Menu Bar
  subscribes through `host.shell.onSpaceOpen()` and owns `.space-open`
  styling. Keep bar ownership state in the typed shell service.

- **0.78.0 (2026-12-18):** two host migrations touched this module. YAML widget bodies render through `host.markdown.render(body, 'widget')` — the module-local `markdown.ts` is retired (the host's renderer is the same sentinel discipline; the 'widget' variant keeps this module's `widget-markdown` CSS family). Canvas ↔ header coordination still rides `SPACE_CHANGED_EVENT` (`events.ts`), but through `host.events.emit/on` instead of raw window events — same name, same detail shapes.

- **0.120.0 dogfood fixes (2026-12-31):** Create New Space, the topbar `+ New Space` button, Import space and the Add-widget note flow now use the shared in-app modal family in `space-dialog.ts` (`openCreateSpaceDialog`, `openImportSpaceDialog`, `openNoteWidgetDialog`) — no `window.prompt()` and no hidden file-input `.click()`, both of which were silent in the embedded browser. Dialog backdrops use `role="dialog"` / `aria-modal`, labelled fields, inline errors and focus restore; the Import file input is a visible `<input type="file" accept=".zip">`. The toolbar is an in-flow reserved row (`position: relative; flex: 0 0 auto`) instead of an absolute floating pill, so it cannot cover widget headers in Canvas or Tiling; canvas/layer/overview heights are `auto`. Overview card Open navigates straight to `?space=<id>` without toggling the overview; the route handler canonicalises the URL (`updateHash()`) after deep-link application and on the bare route so restored space/mode match the address bar.

- **0.120.1 hotfix (2026-12-31):** the host mounts the topbar `bar_start` contribution on the `<button>` element itself, so `new-space.ts` must accept `el.matches('button') ? el : el.querySelector('button')`; querying inside the button alone left the New Space listener unattached. The regression test now pins the self-button shape.

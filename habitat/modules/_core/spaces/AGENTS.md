# _core/spaces — module notes

The spaces canvas. Spaces are data (folders in the writable layer,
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

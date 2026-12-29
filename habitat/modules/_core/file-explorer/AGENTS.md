# _core/file-explorer — module notes

The full file manager over the writable layer (Phase 3 Step 5 as a
read-only browser; **Fidelity Step 7 restored the manager** per
decision D-F-1, which reverses the Phase 3 read-only contract on
Brauk's explicit call).

- The manager's writes go through the core's confined file surface
  (`backend/src/files.ts`): `POST /api/files/write|mkdir|rename|copy|delete`,
  `GET /api/files/read?edit=1` (editor reads, refused over 1 MB as in
  v1), `GET /api/files/download` (files raw, folders as ZIP). These are
  Brauk's own hands in the UI under admin auth — the same trust shape
  as v1's manager. The agent's writes still ride its gated tools; this
  module is not an agent surface.
- Confinement lives in the backend (paths resolve inside their layer
  or fail; symlink escapes included, for writes as well as reads).
  This module renders what the surface returns — file contents via
  textContent only, never innerHTML.
- **Two layers (Filesystem Layout Fix, 2026-12-17):** the door speaks
  display paths — `''` is the virtual root (L0 + L1 entries), `L1/…`
  the writable layer, `L0/…` the image's /opt/ca tree, READ-ONLY. The
  manager lands on L1 (the home button's target), Up from a layer top
  reaches the root, row sublines are full display paths (folders with
  a trailing slash, v1's form), and in L0 / at the root the create,
  rename, cut, delete, and paste affordances hide; the editor opens
  read-only in L0 with a marker. Copying OUT of L0 into L1 is the one
  cross-layer flow. The Files dashboard tile previews L1 (`panel.ts`
  fetches `path=L1`).
- Previews cap at 200 KB with a truncation note; binary files are
  named, never rendered. Downloads ride the broker's `api.download`.
- **Parity form (visual-parity campaign Batch 10, 2026-12-17):** v1's
  single-pane manager — a toolbar row (up / home / path box showing
  the full display path / refresh / create file / create folder), one
  full-width list, and files opening in the modal editor on
  double-click (single click only selects). The 2.0 two-pane
  read-preview layout is retired. The store filters dot-directories
  (.git, .module-cache) out of listings — the layer's machinery, not
  the user's files; dot-files stay visible, matching v1's listing.
  The view must carry every mount the store wires (toolbar roles,
  clipbar, selbar, notice, dialog) — a stub view silently no-ops the
  whole manager (the Batch 1/Batch 10 lesson).
- Mutations in tracked trees are versioned by the backend
  (`noteChange`), so the manager's edits appear in Time Travel.

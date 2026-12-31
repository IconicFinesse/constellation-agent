# _core/file-explorer — module notes

The full file manager over the three layers (L2 private default, L1
editable product source, L0 read-only CA runtime; Phase 3 Step
5 as a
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
- **Three layers:** the door speaks display paths — `''` is the virtual
  root, `L2/…` is private writable state and the manager's default home,
  `L1/…` is editable product source, `L0/…` is read-only CA runtime.
  Single product file saves/deletes route through validated
  product changesets; create/rename/cut/paste are private L2 operations.
  In L0 the editor is read-only with a marker; copy out to L2 is allowed.
  The Files Desktop widget previews L2 (`panel.ts`; declared under
  `widgets:` with fragment `ext/widgets/files.html`).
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
- OS-fit (0.116.0): shell commands `open`, `refresh`, `up`, `new-file`
  and `new-folder` — the last four dispatch namespaced events the store
  listens for (`file-explorer.*`, unsubscribed on unmount). Create
  events only open the dialog in private L2; elsewhere they show a
  notice. The `files` context provider summarizes the current path and
  item count with `open`/`refresh`/`up` actions. Toolbar and row icon
  buttons carry explicit `aria-label`s.
- **0.120.0 deep-linked folders (2026-12-31):** folder navigation is
  URL-backed at `#/m/_core/file-explorer?path=<display path>`
  (`folderFromHash`/`folderHash`/`syncFolderHash`): row opens push, mount
  and refresh sync replace, refresh/update events stay silent, and a
  `popstate` listener reopens the hash folder so reload and Back restore
  the folder. The toolbar shows "Double-click a folder to open it" and
  folder rows carry a double-click title hint.
- **0.121.1 full-height list (2026-12-31):** `.files-root` fills the shell
  content box and `.files-list` flexes into the remaining height and
  scrolls internally. The fixed `max-height: 70vh` cap is retired — it left
  space unused on desktop heights and overflowed the box on short viewports.
- **0.121.2 flush to the Dock (2026-12-31):** the root now ends at the
  Dock's top edge (`--os-dock-inset`, measured by the shell) instead of the
  composer-inclusive `--os-dock-clearance`, and its bottom margin cancels
  the stage's reserved band so the page stays one viewport tall. Brauk's
  call after 0.121.1: the floating composer may overlay the bottom rows,
  the list itself runs the full height.

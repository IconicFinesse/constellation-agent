# _core/time-travel — module notes

The Time Travel page: the writable layer's git history as a first-class
surface (Phase 3 Step 6 as a viewer; **Fidelity Step 7 restored the
operations** per decision D-F-2, reversing the Phase 3 read-only
contract on Brauk's explicit call).

- Reads: `/api/versioning/log?detailed=1` (commits with per-commit
  file changes), `/api/versioning/commit/:hash` (diff),
  `/api/versioning/file` (per-file history) — `backend/src/versioning.ts`.
- Operations are admin actions executed by the backend, always behind
  this page's preview dialogs: **Travel** (`POST /api/versioning/travel`)
  hard-resets the layer to a commit; the head left behind is preserved
  (`.git/ca2-preserved-head` + the page's return banner) so forward
  travel stays possible, and pending changes are committed first,
  never eaten. **Revert** (`POST /api/versioning/revert`) lands as a
  NEW history point with inverse changes; conflicts abort cleanly and
  the dialog shows a readable summary with the raw error in an
  expandable technical-details block. These are Brauk's own hands in
  the UI under admin auth (v1's shape); the agent's own changes still
  ride its gated tools.
- One repository: 2.0's layer is a single git repo, so v1's repository
  picker has no counterpart — recorded deviation, not an omission.
- Diff rendering is textContent-only, line-classed (added / deleted /
  hunk amber / meta blue / context dim), refused over 1 MB.
- The tracked trees are modules/, spaces/, memory/, skills/,
  starforge/ — where agent self-modification actually happens.

# _core/time-travel — module notes

The Time Travel page: private L2 and editable product L1 git history as
a first-class surface (Phase 3 Step 6; **Fidelity Step 7 restored the
operations** per D-F-2; the System layer split the histories and added a
Private/System/Both selector).

- Reads: `/api/versioning/log?detailed=1&scope=private|system|all`,
  `/api/versioning/commit/:hash?scope=…`, `/api/versioning/file` —
  `backend/src/versioning.ts` and `system-layer.ts`.
- Operations are admin actions always behind preview dialogs. **Travel**
  hard-resets only the selected repository; the head left behind is
  preserved with its scope in the return banner and pending private
  changes are committed first. **Revert** lands a new inverse commit.
  Product travel/revert is staged and validated before live moves;
  private and product repositories never move each other. Conflicts
  abort cleanly with raw details in an expandable block.
- Diff rendering is textContent-only, line-classed (added / deleted /
  hunk amber / meta blue / context dim), refused over 1 MB.
- Tracked private trees: modules (never `_core`), spaces, memory, skills,
  starforge, dashboard, identity. Product trees: `modules/_core`, authoring,
  starter, root. Product history is exported as a bundle for PRs, never
  pushed from CA.
- OS-fit (0.116.0): `shell.commands` declares `open`, `refresh` and
  layer-focus events (`layer-private`, `layer-system`, `layer-all`);
  the store listens for `time-travel.*` events (unsubscribed on unmount)
  and applies layer focus through `setScope()`. The `time-travel`
  context provider publishes layer, commit count and active file filter
  with `open`/`refresh` actions. The side tools wrap at narrow widths.

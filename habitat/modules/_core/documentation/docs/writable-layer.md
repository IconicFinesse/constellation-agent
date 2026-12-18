# The Writable Layer

Two layers, one of them writable:

- **L0 — the system layer.** The image itself: the backend, the
  window, the shipped modules. Read-only — it changes only when a
  new image ships. The Files page can browse and read it (reading a
  shipped module is often the fastest way to understand it), but no
  write reaches it.
- **L1 — the writable layer.** Everything else, in one volume:
  config, the protected `.service/` corner (the auth record and the
  provider key live there), the agent's trees — modules, spaces,
  memory, skills, sessions, uploads, its own profile — and
  **`brauk/`, the user's own home folder** for free-form files.

Until 2026-12-17 the writable side was split into an L1 admin zone
and an L2 agent world. In a single-user system the split protected
nothing the service didn't already mediate, so it was collapsed:
one volume, one home, and the file manager shows both layers from
a single root.

## Versioning

Six trees in L1 are tracked in a single git repository rooted at
the layer: `modules/`, `spaces/`, `memory/`, `skills/`,
`starforge/`, and `dashboard/`. Every change — the agent's writes,
module installs, file-manager edits, admin removals — lands as a
commit with a message naming what made it. (`brauk/` is plain
storage, deliberately outside the tracked set.)

### Time Travel

The [Time Travel](../..) page reads that record. **Travel**
hard-resets the layer to a chosen commit: pending changes are
committed first (never silently eaten) and the head you leave is
preserved so you can travel forward again. **Revert** undoes one
commit as a new history point, leaving the original in the record.

## Backups

A weekly timer snapshots L1 to the host's backup directory,
keeping the four most recent. The backup is a tarball of files,
not a database dump — restoring is extracting it back into place.
(Backups from before 2026-12-17 hold an `l1` + `l2` pair; the `l2`
tree is what became L1's content.)

> Sessions and the trail live in L1 but outside the tracked trees:
> they are the engine's working records, not user content, and they
> do not enter the git history.

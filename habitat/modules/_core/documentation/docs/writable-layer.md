# The Writable Layer

The agent's home is split into two zones:

- **L1 — the admin zone.** Config, the auth record, the provider
  key. The service reads it; agent code never sees it. The one corner
  the service itself may write is `.service/` inside L1.
- **L2 — the writable layer.** Everything the agent owns: modules,
  spaces, memory, skills, sessions, uploads, its own profile. This is
  the layer the Files page browses and the agent's tools write to.

## Versioning

Five trees in L2 are tracked in a single git repository rooted at
the layer: `modules/`, `spaces/`, `memory/`, `skills/`, and
`starforge/`. Every change — the agent's writes, module installs,
file-manager edits, admin removals — lands as a commit with a
message naming what made it.

### Time Travel

The [Time Travel](../..) page reads that record. **Travel**
hard-resets the layer to a chosen commit: pending changes are
committed first (never silently eaten) and the head you leave is
preserved so you can travel forward again. **Revert** undoes one
commit as a new history point, leaving the original in the record.

## Backups

A weekly timer snapshots the layer (L1 config + L2) to the host's
backup directory, keeping the four most recent. The backup is a
tarball of files, not a database dump — restoring is extracting it
back into place.

> Sessions and the trail live in L2 but outside the tracked trees:
> they are the engine's working records, not user content, and they
> do not enter the git history.

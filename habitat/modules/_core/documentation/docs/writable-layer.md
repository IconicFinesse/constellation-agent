# The Layers

The habitat has three layers, each with one owner and one write path.

| Layer | Address | Holds | Changes through |
|---|---|---|---|
| **L0** | `/opt/ca` and `L0/…` | Read-only CA program: backend, window, compiler, module host, `VERSION` | A new program image only; no product copy lives here |
| **L1** | `/l1/system` and `L1/…` | Editable product source: shipped `_core` modules, `authoring/`, `starter/`, and the `root/AGENTS.md` rail | Host import from GitHub release, validated product changesets |
| **L2** | `/l1` and `L2/…` | Private lived-in state: config, `.service/`, private modules, spaces, memory, skills, identity, sessions, uploads, `brauk/` | Direct private writes, versioned in the private repository |

The Files page and file tools address all three explicitly. `L0/` is
browsable and read-only. `L1/` is editable product source but direct
write verbs route through the candidate validator and product commit.
`L2/` is private and never added as a remote to the public product
repository. Bare paths remain private (L2); an old `L1/` address is
never a synonym for private state.

## Product history and host updates

L1 is a real sparse checkout of the public source repository at
`/l1/system`, on branch `live`. `refs/ca2/seeded` names the last
accepted release. Product edits are ordinary commits whose files are
limited to `modules/_core/**`, `authoring/**`, `starter/**`, and
`root/AGENTS.md`.

GitHub is the top-level product source, authored and pushed by Brauk,
Iris, and Nell — never by CA. The runtime image carries no product
bundle. A host command prepares a release bundle from a clean GitHub
checkout and mounts it read-only for provisioning or updating L1. An
unedited product fast-forwards; with local commits the release is
staged, validated, and merged with local work preserved. Conflicts,
dirty trees, or invalid candidates leave live untouched. Deferred
releases do not rewrite local work.

**Admin → System** shows live/accepted/offered commits and changed
paths, serves release and local diffs, lists local commits since the
accepted release, offers per-module **Take shipped** and **Reset to
accepted**, whole-product restore to `seeded`, and **Export product
bundle**. The Modules and System views mark shipped modules touched by
local commits as **Locally modified**. Resets are new commits; old work
remains in history. An export is a review handoff: a person promotes it
on the host with `habitat/drills/promote-product-export.sh`, which
verifies the base tree against `main`, applies the product diff under
`habitat/` on a new branch, bumps the Dockerfile version, and commits;
the person then runs tests, adds the build record, pushes, and opens a
PR. CA has no network remote and never pushes.

An explicit `CA_RECOVERY=1` start disables product and private modules
for troubleshooting but supplies no L0 fallback modules. Restart without
the flag after repairing or restoring L1 from a host release. Rollback
to an old image on a migrated volume uses the paired volume snapshot.

## Private versioning

Seven private trees are tracked in a git repository rooted at L2:
`modules/` (never `_core`), `spaces/`, `memory/`, `skills/`, `starforge/`,
`dashboard/` (the Desktop layout record), and `identity/`. Every private change lands as a private
commit. The product checkout at `system/` has its own repository and is
hidden from private paths.

[Time Travel](../..) has a Private/System/Both selector. **Travel**
hard-resets only the selected repository and preserves the head left
behind. **Revert** lands an inverse commit. System travel/revert is
validated as a candidate before activation. The two repositories never
move each other.

## Starter assets

Product starter Desktop layout (`L1/starter/dashboard/layout.json`),
starter home-space widgets, and generic identity documents live at
`L1/starter/`. They seed only when private counterparts are missing.
Editing starter source changes defaults for future private layouts; it
never overwrites a lived-in Desktop layout, home space, skill, or identity
document. The Desktop's *Restore starter* action copies the active
product starter into the private layout as a normal private write.

## Backups

The weekly timer snapshots the whole `/l1` named volume (product checkout
`system/` plus private L2 trees, sessions, and the trail), keeping the
four most recent. Restoring extracts the tarball into a fresh volume.
Sessions and the engine trail remain outside both tracked trees and are
never hand-edited or rewritten. See [Migration and Troubleshooting](docs/migration-and-troubleshooting.md)
for upgrade and rollback practice.

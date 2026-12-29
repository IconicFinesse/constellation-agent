# The Layers

The habitat has three layers, each with one owner and one write path.

| Layer | Address | Holds | Changes through |
|---|---|---|---|
| **L0** | `/opt/ca` and `L0/…` | Read-only backend, window, compiler, module host, and verified factory seed (`/opt/ca/factory`) | A new image / release bundle only |
| **L1** | `/l1/system` and `L1/…` | Editable product source: shipped `_core` modules, `authoring/`, `starter/`, and the `root/AGENTS.md` rail | Validated, committed product changesets |
| **L2** | `/l1` and `L2/…` | Private lived-in state: config, `.service/`, private modules, spaces, memory, skills, sessions, uploads, `brauk/` | Direct private writes, versioned in the private repository |

The Files page and file tools address all three explicitly. `L0/` is
browsable and read-only. `L1/` is editable product source but direct
write verbs route through the candidate validator and product commit.
`L2/` is private and never added as a remote to the public product
repository. Bare paths remain private (L2); an old `L1/` address is
never a synonym for private state.

## Product history and image updates

L1 is a real sparse checkout of the public source repository at
`/l1/system`, on branch `live`. `refs/ca2/seeded` names the last
accepted factory release. Product edits are ordinary commits whose
files are limited to `modules/_core/**`, `authoring/**`, `starter/**`,
and `root/AGENTS.md`.

Each image carries a git bundle in its verified factory seed. At boot
the local bundle is checked against `product-release.json`. An unedited
product fast-forwards automatically before modules load. Once local
product commits exist, a release appears as **pending** and never
rewrites the checkout; **Apply on next start** performs a staged merge,
validation, and activation. Conflicts or invalid candidates leave live
untouched. **Defer** silences that offered release without changing
local work. A candidate that fails compile or module load never
replaces the currently working product.

**Admin → System** shows live/accepted/offered commits and changed
paths, serves release and local diffs, offers per-module **Take shipped**
and **Reset to accepted**, whole-product restore to `seeded`, and
**Export product bundle**. Resets are new commits; old work remains in
history. The bundle is fetched into Brauk's ordinary source checkout for
a branch and PR; CA has no network remote and never pushes.

An explicit `CA_RECOVERY=1` start serves factory modules only and
disables writable modules. Admin → System stays available to export
local work or restore the product. Remove the flag and restart normally.
This first layer migration is not compatible with an old image on the
migrated volume; rollback to a pre-layer image uses the paired volume
snapshot.

## Private versioning

Six private trees are tracked in a git repository rooted at L2:
`modules/` (never `_core`), `spaces/`, `memory/`, `skills/`,
`starforge/`, and `dashboard/`. Every private change lands as a private
commit. The product checkout at `system/` has its own repository and is
hidden from private paths.

[Time Travel](../..) has a Private/System/Both selector. **Travel**
hard-resets only the selected repository and preserves the head left
behind. **Revert** lands an inverse commit. System travel/revert is
validated as a candidate before activation. The two repositories never
move each other.

## Starter assets

Product starter dashboard layout and starter home-space widgets live at
`L1/starter/`. They seed only when private counterparts are missing.
Editing starter source changes defaults for future private layouts; it
never overwrites a lived-in dashboard, home space, or skill. The
dashboard's *Restore starter* action copies the active product starter
into the private layout as a normal private write.

## Backups

The weekly timer snapshots the whole L1 named volume, including
`system/`, private trees, sessions, and the trail, keeping the four most
recent. Restoring extracts the tarball into a fresh volume. Sessions
and the engine trail remain outside both tracked trees and are never
hand-edited or rewritten.

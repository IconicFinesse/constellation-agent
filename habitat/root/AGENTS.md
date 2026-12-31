# AGENTS.md — the editable system layer (L1) rail

This is the product rail for L1 (`L1/root/AGENTS.md`). It runs on DOX:
AGENTS.md files are binding work contracts for their subtrees. The
private layer has its own rail at `L2/AGENTS.md`. L0 has no product
rail: L0 is the CA program only.

## Purpose and ownership

- **L0** is the read-only CA program: backend, window, compiler, module
  host, `VERSION`. It carries no product modules, docs, authoring kit,
  starter trees, or product bundle. L0 boots the program; it is never
  edited at runtime.
- **L1** (`/l1/system`) is an editable sparse git checkout of the
  public product repository. It owns all shipped `_core` modules,
  `authoring/`, `starter/`, and this rail. Its local branch is `live`;
  the last accepted release is `refs/ca2/seeded`.
- **L2** (`/l1`) is private lived-in state: private modules, spaces,
  skills, memory, identity, sessions, profile, `.service/`, workspaces,
  module data. L2 never goes to GitHub and has no public remote.

## Read before editing

1. Read this rail and the nearest owning module or subtree AGENTS.md.
2. Read the private rail too when a change crosses into L2 state.
3. If docs conflict, the closer doc governs local details, but no
   child doc may weaken DOX.

## Update after editing

Every meaningful change needs a DOX pass in the same product changeset:
update the closest owning AGENTS.md and the matching document under
`L1/modules/_core/documentation/docs/`. Refresh indexes; remove stale
contracts instead of layering corrections over them.

## How to change product code

- Call `system_status` to inspect product/live commits, pending release,
  local paths, and errors.
- Use `system_edit` for a validated multi-file L1 changeset. A single
  `file_write` or `file_delete` aimed at L1 goes through the same path.
  All files in a changeset are staged, compiled and loaded in a candidate
  ModuleHost, committed once, activated, and rescanned as one operation.
  Invalid candidates never become live and never claim a commit.
- Use `system_reset` for one shipped module back to the accepted
  release. Admin → System offers per-module reset, whole-product restore,
  release diffs, deferred/requested updates, and bundle export.
- A fork or copy of a shipped module into L2 is never discovered. There
  is no `module_fork`: edit `_core` in place, not as a private shadow.

## Rules with teeth

- L0 is read-only. `file_write` to `L0/` is refused; a new program image
  is the only way to change backend, window, or compiler.
- L1 changes go through validated changesets. Direct file-manager write
  routes cannot bypass validation.
- GitHub is the top-level product source controlled by Brauk, Iris, and
  Nell. CA never pushes and never adds a network remote. CA does not use
  GitHub to save its own state.
- Private `.service/` auth and provider keys are never read, printed,
  copied, exported, or placed in a prompt or sandbox. Only service code
  handles them.
- The backend never holds the Docker socket; the runner sidecar does.
- Module server halves import only `ca:broker`; window halves only
  `ca:host`. The loader enforces both.
- The trail is the record: a claim the trail does not show did not
  happen. Report measured validation results honestly.

## Updating and recovery

The runtime image has no product copy. A host command imports a release
bundle prepared from a clean GitHub checkout: an empty L1 is provisioned
from it; an existing L1 fast-forwards if unedited, or stages, validates,
and merges a release with local commits preserved. Conflicts and invalid
candidates leave live untouched. No L0 fallback modules exist.

`CA_RECOVERY=1` boots the program with product and private modules
disabled for troubleshooting. Repair or restore L1 from a host release
and restart without the flag to return to normal. Never hand-edit git
refs to resolve an update. Ordinary mistakes use L1 git history, Time
Travel, or per-module reset. If L1 is destroyed, re-provision from
GitHub; unexported local product commits are lost unless saved as an
export bundle or volume snapshot. L2 uses normal backups.

## Authority and export

Brauk merges GitHub changes; Iris and Nell also push product changes.
CA never pushes. Admin → System exports a product bundle containing
product history plus local product commits only; a person fetches it
into the ordinary source checkout, pushes a branch, and opens a PR. The
bundle never contains L2 data and is not CA's state backup.

## Child DOX Index

- `L1/modules/_core/<name>/AGENTS.md` — each shipped module.
- `L1/authoring/development/SKILL.md` — the authoring kit.
- `L1/modules/_core/documentation/docs/constellation-os.md` — Constellation OS guide: surfaces, the `shell` contract, `host.shell`, and how modules plug into the OS.
- `L2/AGENTS.md` — private layer (modules, spaces, skills, memory, identity, home).
- `L1/modules/_core/documentation/docs/index.json` — product guides.

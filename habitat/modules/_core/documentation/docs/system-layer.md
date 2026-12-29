# The System Layer

The system layer lets Constellation Agent improve its own shipped
product code without forking it or baking a new image for every change.

## What is editable

L1 is a sparse git working tree at `/l1/system`. Its paths are exactly:

- `modules/_core/**` — all shipped modules, including `_core/agent` and
  `_core/dashboard`;
- `authoring/**` — the authoring kit and templates;
- `starter/**` — default dashboard layout and starter home-space assets;
- `root/AGENTS.md` — the product rail.

L0 remains the boot core and factory recovery source. L2 remains
private state. None of Brauk's modules, spaces, sessions, memory,
profile, `.service/`, or other private files enter L1.

## Editing and validation

Use the gated `system_edit` tool with a list of `{path, content}` (or
`content: null` to delete) and a commit message. Use `system_status` for
a read-only summary. One-file `file_write`/`file_delete` aimed at L1 use
the same mechanism. Private `file_write` stays direct L2 behaviour.

A changeset makes a staging worktree, applies all files, validates every
changed module's manifest/server/browser stores (and the full server
scan), commits once, activates live, and rescans once. A compile,
manifest, or load error returns before live changes. This catches code
and registration failures; browser visual/runtime defects still need
dogfood or recovery.

Product modules are not forked or shadowed in private `modules/_core`.
Use `system_reset` to restore one shipped module from the last accepted
release. The old work remains a commit. Product work is real git commits
suitable for normal branches and PRs.

## Image updates

Each image's factory seed carries a verified local git bundle and
release record. At startup:

1. Unedited L1 fast-forwards automatically to the new release.
2. With local commits, L1 stays unchanged and reports **pending**.
3. **Apply on next start** merges in staging and validates it.
4. **Keep mine / defer** silences that offered release.
5. A conflict, dirty tree, or invalid candidate never calls `git reset`
   over live and never activates the candidate.

The Admin **System** tab shows release/local commits and diffs, allows
per-module **Take shipped** or **Reset to accepted**, whole-product
restore, and bundle export. Export contains public product history plus
local product commits only, never private state. Brauk fetches the
bundle into the normal source checkout, pushes a branch, and opens a
PR; CA has no network remote, credentials, or automatic GitHub flow.

## Recovery

Set `CA_RECOVERY=1` and start the habitat to load verified factory L0
modules only. Writable and private modules stay disabled and the UI
labels recovery mode. Admin → System can export L1 work and restore it
to the accepted release. Restart without the flag to return to normal.
Recovery is for runtime defects validation cannot catch, not an excuse
to bypass failed validation.

Rollback from this layer model to a pre-layer image needs the paired
pre-migration volume snapshot. Product edits and later release mistakes
are recovered by git commits or recovery reset without restoring L2.
The one-shot migration also retires the old seeded L2 `authoring/` copy
when the product kit exists at L1 `system/authoring/`, and excludes the
product checkout and state directories from private git status.

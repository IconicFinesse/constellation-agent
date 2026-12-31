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

L0 carries the CA program only: backend, window, compiler, module host,
and `VERSION`. It carries no product modules, docs, authoring kit,
starter trees, or product bundle. L2 remains private state. None of
Brauk's modules, spaces, sessions, memory, profile, `.service/`, or
other private files enter L1.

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

## Presentation & Integration

Private L2 modules (`modules/<author>/<name>/`, author never `_core`) can
have their presentation edited non-destructively from Admin → Modules →
**Presentation & Integration** (or the admin presentation routes in
*Server API*). The flag fields are `shell.app` (boolean), `shell.launcher`
(boolean), and the `visible` / `enabled` booleans of already-declared
`shell.commands[]` entries. **Add capability** actions (`{ "add":
"settings-pane" | "widget" | "command" | "background" }`) generate only
missing files from validated presets and append their manifest
declarations — Settings pane (`settings-pane.html`/`.ts`), widget
(`ext/widgets/card.html` + `panel.ts`), menu & command (route `open` plus
active-app menu, only for a module with a view), and background/server
(`server.ts` + one safe storage tool). Existing files and declarations
are never overwritten: conflicts, existing files, and missing views are
refused (409/400), and shipped `_core` modules are refused (403). Every
accepted edit or add validates the complete candidate manifest before any
write, uses an atomic temp-file + rename `module.yaml`, versions every new
file plus `module.yaml` as a private-layer commit, and triggers a module
rescan. Unknown fields, unknown command ids, bad values, invalid/traversal
names, and missing manifests are refused. Module cards show capability
badges (App, Settings, Widgets, Commands, Context, Service). Shipped
`_core` modules are product source and use the gated `system_edit` path
(Admin → System) instead; the presentation routes return 403 for them.

## GitHub and host imports

GitHub is the official top-level source of the product, controlled by
Brauk, Iris, and Nell. CA never connects to GitHub, never pushes, and
does not use GitHub to store its own state. CA's L2 data and local L1
commits stay local; normal volume backups protect the estate.

The release path is one-way from GitHub to CA:

1. A human prepares a release bundle on the host from a clean source
   commit with `habitat/drills/prepare-product-release.sh`.
2. The host installs or updates L1 with `habitat/drills/import-product.sh`
   (or the one-shot `import-product.js` container command), mounting the
   bundle read-only. The runtime image has no product copy.
3. On an empty L1 the import provisions the checkout from the bundle.
   On an existing L1 it fast-forwards an unedited checkout, or stages and
   validates the offered release with local commits preserved.
4. Conflicts, dirty trees, and invalid candidates leave live untouched.

If the runtime is started with a host release mounted at
`CA_RELEASE_DIR`, the Admin **System** tab can show that offered release
and apply or defer it on the next start in the same way. Without a
mounted release, normal CA starts from the installed L1 release and has
no network update path.

## Export handoff

The Admin **System** tab shows release/local commits and diffs, changed product areas, local
commits since the accepted release, and allows per-module **Take shipped**, **Reset to
accepted**, whole-product restore, and bundle export. The Modules tab marks shipped `_core`
modules changed since the accepted release with **Locally modified**. Export contains public
product history plus local product commits only (`refs/heads/live` and `refs/ca2/seeded`), never
private state or L2 data.

A person — Brauk, Iris, or Nell — promotes an export on the host with the promotion drill:

```bash
habitat/drills/promote-product-export.sh \
  --bundle /path/ca2-product.bundle \
  --branch iris/NN-<slug> --version <next>
```

The drill verifies that the export's seeded base matches `main`'s product trees, refuses any
local commit touching a non-product path, applies the combined product diff under `habitat/`
onto a new branch from `main`, bumps the Dockerfile version, and commits once with the local
commit list in the message. It never pushes, merges, builds, or deploys; tests, build-record
entry, PR, and deployment stay in the normal host workflow. This is a review handoff, not CA
saving its state to GitHub.

## Recovery

No product recovery copy lives in L0. Ordinary mistakes recover from L1
git history, Time Travel, or per-module reset. If L1 is destroyed,
re-provision it from the official GitHub source with a host release
bundle. That restores the last official release; unexported local
product commits are lost unless saved as an export bundle or volume
snapshot. L2 is recovered from normal backups.

`CA_RECOVERY=1` still starts the program with L1/L2 modules disabled for
troubleshooting; it does not supply fallback product modules. Use the
host import command to repair or restore the product, or restart without
the flag.

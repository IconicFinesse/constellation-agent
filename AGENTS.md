# AGENTS.md — Constellation Agent repository rail

This is the repository-wide DOX contract. AGENTS.md files are binding work
contracts for their subtrees. A closer AGENTS.md owns local details but may
not weaken this rail.

## Repository layout and ownership

| Path | Owns |
|---|---|
| `habitat/` | CA 2.0, the living program: container image and compose stack, TypeScript backend, window, runner/sandbox/browser images, product modules and authoring kit, lifecycle drills, and the CA 2.0 build record. |
| `legacy/v1/` | Complete archived CA v1 reference implementation, frozen at v1.6.1: browser runtime, thin server, CLI, tests, Electron packaging, and original v1 docs. |
| `.github/` | Shared repository presentation and the explicit v1 desktop release workflow/helper/tests. |
| `README.md`, `FORK.md`, `LICENSE` | Current CA 2.0 front door, current provenance, and unchanged license. |

CA 2.0 is the repository's product. The v1 archive is not feature abandonment:
not every v1 capability is ported or tested in CA 2.0. Preserve v1 source,
history, and runnable behavior; `legacy/v1/PARITY.md` is the source-backed
capability record.

## CA 2.0 rules

- **L0** (`/opt/ca` in the image) is the read-only CA program: backend,
  window, compiler, module host, `VERSION`. Never add product modules, docs,
  authoring kits, starter trees, or private state to L0.
- **L1** (`/l1/system`) is editable product source: `modules/_core/**`,
  `authoring/**`, `starter/**`, `root/AGENTS.md`. Edit through validated
  product changesets; raw writes that bypass candidate validation are refused.
- **L2** (`/l1`) is private lived-in state: config, `.service/`, sessions,
  memory, skills, identity, spaces, private modules, uploads, module data. It never
  enters this repository or any public remote. Never read, print, copy, or
  commit service keys.
- The backend never holds the Docker socket. The runner sidecar is the only
  Docker-socket holder; sandbox runs are disposable, non-root, network-off,
  and capability-dropped.
- Build one image at a time on a deployment host. The full Docker build is the
  CA 2.0 verification gate; report actual observed suite counts, never
  projected counts.
- CA 2.0 product changes require a plan, Brauk's approval, a build, verification,
  and a report, one task at a time. A product image version bump in
  `habitat/Dockerfile` and the matching build-record entry in
  `habitat/AGENTS.md` land in the same PR as the build they describe.
- Do not deploy, cut a product release tag, dispatch a release workflow, or
  change either live installation as part of a repository-only slice.

## Legacy v1 rules

- Treat `legacy/v1/` as an archived, complete tree. Preservation fixes are
  mechanical (paths, nested updater/supervisor behavior, tests); do not port
  new product features into v1 or delete it as cleanup.
- Run v1 commands from `legacy/v1/`; its `package.json`, Electron app root, and
  desktop scripts are relative to that directory. Open `legacy/v1` as the VS
  Code workspace to use its launch configuration.
- `legacy/v1/AGENTS.md` and descendant rails govern the archived tree,
  including its browser-first architecture and v1 test/native/release contracts.
- The root `Release Desktop (v1)` workflow accepts only v1 and `v0.66-fork.N`
  tags, resolves the v1 root for pre-move and nested tags, and skips CA 2.0
  tags explicitly. Do not present v1 desktop packaging as a CA 2.0 edition.

## GitHub workflow

- `main` is the single source of record. Every branch PRs into `main` directly;
  there is no integration branch. Branch names: `<agent>/<number>-<slug>`.
- Branch from current `main`; if it moved, rebase or merge before opening the
  PR and say so when non-trivial.
- PR title states what lands and its version when it is a build. Every PR body
  contains **What changed / Verified / Not done–needs Brauk**, with actual
  suite counts and real verification evidence. Keep the body fresh when state
  changes.
- **Merging follows verification.** Brauk delegated PR merges to Iris (2026-12-30):
  once a PR's checks and acceptance evidence are verified, Iris may merge it
  and report PR state, new `main` head, and for deploys the live version.
  Major-slice approval, release calls, and destructive/irreversible decisions
  remain Brauk's.
- **Release tags (`v*`) are cut only from commits already merged to `main`.**
  Never from branch heads.
- **Archive preservation-tag exception:** non-release `archive/*` tags are the
  sole exception. With Brauk's explicit approval, an archive tag may pin an
  otherwise unmerged historical branch tip exactly. Such tags never create a
  GitHub release, are never workflow inputs, and are never moved.

## Secrets and private state

- Never commit sessions, memory, profile, `.service/`, uploads, private module
  data, credentials, keys, or personal host/network details.
- Secrets never appear in commits, PR bodies, build records, or summaries.
  Report that a credential exists and where, never its value.

## DOX workflow

1. Read this rail and every applicable child AGENTS.md before editing.
2. Use the nearest owner for local contracts and parent rails for repo-wide
   rules.
3. After a meaningful change, update the closest owning AGENTS.md and matching
   product docs, remove stale or contradictory text, and refresh child indexes.

## Child DOX Index

- `/habitat/AGENTS.md` — CA 2.0 container habitat, product contracts, and
  per-build record.
- `/legacy/v1/AGENTS.md` — archived CA v1 repository rail and descendant
  index.

Top-level repository documents:

- `/README.md` — CA 2.0 overview, quick start, editing flow, and legacy pointer.
- `/FORK.md` — current provenance and signpost to the preserved v1 charter.
- `/LICENSE` — unchanged MIT license.
- `/legacy/v1/PARITY.md` — source-backed v1-to-v2 capability parity record.

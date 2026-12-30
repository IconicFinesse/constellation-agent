# DOX framework

- DOX is highly performant AGENTS.md hierarchy installed here
- Agent must follow DOX instructions across any edits

## Archived v1 subtree and inheritance

This directory is the complete CA v1 tree, frozen at v1.6.1 except for
preservation fixes and reviewed PRs into `main`. The repository root is CA 2.0
(`habitat/`, container backend/window/runner, L0/L1/L2 habitat). Do not port
new product features into this subtree or delete it as cleanup; v1 is not
abandoned and its parity status lives in `legacy/v1/PARITY.md`.

- Root `/AGENTS.md` owns repository-wide structure, GitHub workflow, secrets,
  DOX, and the `archive/*` preservation-tag exception.
- `main` is the single source of record. Every branch PRs into `main` directly.
- Keep v1 commands rooted at `legacy/v1`; `legacy/v1` is the VS Code workspace
  for `.vscode/launch.json`. Its npm scripts, supervisor, and packaged app must
  still work from the nested tree while resolving the enclosing Git checkout.
- The root `Release Desktop (v1)` workflow owns v1 and `v0.66-fork.N` release
  automation. It resolves both pre-move and nested v1 roots and skips CA 2.0
  tags. Do not present v1 desktop packaging as a CA 2.0 edition.
- Preservation tags are `archive/*` and never create releases, feed workflow
  inputs, or move. Normal `v*` tags follow the root rail.

## Core Contract

- AGENTS.md files are binding work contracts for their subtrees
- Work products, source materials, instructions, records, assets, and durable docs must stay understandable from the nearest applicable AGENTS.md plus every parent AGENTS.md above it

## Read Before Editing

1. Read the root AGENTS.md
2. Identify every file or folder you expect to touch
3. Walk from the repository root to each target path
4. Read every AGENTS.md found along each route
5. If a parent AGENTS.md lists a child AGENTS.md whose scope contains the path, read that child and continue from there
6. Use the nearest AGENTS.md as the local contract and parent docs for repo-wide rules
7. If docs conflict, the closer doc controls local work details, but no child doc may weaken DOX

Do not rely on memory. Re-read the applicable DOX chain in the current session before editing.

## Update After Editing

Every meaningful change requires a DOX pass before the task is done.

Update the closest owning AGENTS.md when a change affects:

- purpose, scope, ownership, or responsibilities
- durable structure, contracts, workflows, or operating rules
- required inputs, outputs, permissions, constraints, side effects, or artifacts
- user preferences about behavior, communication, process, organization, or quality
- AGENTS.md creation, deletion, move, rename, or index contents

Update parent docs when parent-level structure, ownership, workflow, or child index changes. Update child docs when parent changes alter local rules. Remove stale or contradictory text immediately. Small edits that do not change behavior or contracts may leave docs unchanged, but the DOX pass still must happen.

## Hierarchy

- Root AGENTS.md is the DOX rail: project-wide instructions, global preferences, durable workflow rules, and the top-level Child DOX Index
- Child AGENTS.md files own domain-specific instructions and their own Child DOX Index
- Each parent explains what its direct children cover and what stays owned by the parent
- The closer a doc is to the work, the more specific and practical it must be

## Child Doc Shape

- Create a child AGENTS.md when a folder becomes a durable boundary with its own purpose, rules, responsibilities, workflow, materials, or quality standards
- Work Guidance must reflect the current standards of the project or user instructions; if there are no specific standards or instructions yet, leave it empty
- Verification must reflect an existing check; if no verification framework exists yet, leave it empty and update it when one exists

Default section order:
- Purpose
- Ownership
- Local Contracts
- Work Guidance
- Verification
- Child DOX Index

## Style

- Keep docs concise, current, and operational
- Document stable contracts, not diary entries
- Put broad rules in parent docs and concrete details in child docs
- Prefer direct bullets with explicit names
- Do not duplicate rules across many files unless each scope needs a local version
- Delete stale notes instead of explaining history
- Trim obvious statements, repeated rules, misplaced detail, and warnings for risks that no longer exist

## Closeout

1. Re-check changed paths against the DOX chain
2. Update nearest owning docs and any affected parents or children
3. Refresh every affected Child DOX Index
4. Remove stale or contradictory text
5. Run existing verification when relevant
6. Report any docs intentionally left unchanged and why

## v1 User Preferences (scoped to this archived tree)

- Constellation Agent is a browser-first AI agent runtime; keep as much agent logic in the browser as possible.
- Prefer frontend changes over backend changes. Backend work is exceptional and belongs only to security, integrity, multi-user isolation, or runtime-stability needs that cannot be safely enforced in the browser.
- If backend work is needed and the user did not explicitly ask for it, ask permission first and state the narrow backend change required.
- Implement only what the user explicitly asked for; do not invent new features, cleanup behavior, policies, or product changes without asking.
- Keep implementations lean, readable, and reusable; prefer existing module boundaries, deterministic discovery, explicit contracts, and ES module syntax.
- Do not keep compatibility shims, alias paths, mirrored implementations, or generated artifacts unless the user explicitly asks for them.
- Do not add tracked scratch, temporary, generated binary, staged release, or hidden throwaway repo content unless the user explicitly asks for a durable checked-in fixture.

## Child DOX Index

- `/legacy/v1/app/AGENTS.md` - app/ is the primary archived v1 runtime.
- `/legacy/v1/commands/AGENTS.md` - commands/ contains CLI command modules used by space.
- `/legacy/v1/packaging/AGENTS.md` - packaging/ contains native app hosts and the packaging surface around them.
- `/legacy/v1/server/AGENTS.md` - server/ is the thin local infrastructure runtime.
- `/legacy/v1/tests/AGENTS.md` - tests/ owns v1 verification harnesses and evaluation fixtures.

Top-level v1 project docs under this archived subtree (not subtree contracts):

- `/legacy/v1/PARITY.md` - source-backed v1-to-CA-2.0 capability comparison.
- `/legacy/v1/PROJECT-THESIS.md` - v1 scope decision and the editions model.
- `/legacy/v1/ROADMAP.md` - v1 product tiers: shipped, selected, in progress, exploring.
- `/legacy/v1/PLAN.md` - v1 execution board: phase state, lane composition, gates, owner queue.
- `/legacy/v1/ISSUES.md` - upstream issue ledger mapped against fork work state.
- `/legacy/v1/DESIGN-PHILOSOPHY.md` - borrowed design principles with their code anchors.
- `/legacy/v1/ANALYSIS-space-agent-reference.md` - architecture and philosophical analysis of the upstream baseline.
- `/legacy/v1/FORK.md` - preserved v1 fork charter and provenance.

These are public documents: they carry no personal hostnames, private-network
addresses, tunnel identifiers, credentials, or maintainer identity. Local
operational notes stay out of the repository.

# DOX framework

- DOX is highly performant AGENTS.md hierarchy installed here
- Agent must follow DOX instructions across any edits

## Repository layout and GitHub workflow

- `habitat/` is CA 2.0, the living program (beta, daily driver). The repo
  root is CA v1, frozen at v1.6.1 — do not develop it. `packaging/` and
  `.github/` are shared release machinery.
- `main` is the single source of record. Every branch PRs into `main`
  directly; there is no integration branch. The old `ca2` branch is retired.
- Branch names: `<agent>/<number>-<slug>` (e.g. `iris/22-editable-system-layer`,
  `nell/release-version-beta`).
- PR title states what lands and its version. PR body states what changed,
  how it was verified (actual suite counts), and what is not done or needs
  the owner. No empty descriptions.
- Build record entry in `habitat/AGENTS.md` and the Dockerfile version bump
  land in the same PR as the build they describe.
- Tags are cut only from commits already merged to `main`, never from branch
  heads. Beta tags use the `vX.Y-beta.N` shape.
- Merging is the owner's call. Agents open PRs; the owner merges.
- After merging, verify: PR state, main head, and (for deploys) the live
  health endpoint version matches the record.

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

## User Preferences

- Constellation Agent is a browser-first AI agent runtime; keep as much agent logic in the browser as possible.
- Prefer frontend changes over backend changes. Backend work is exceptional and belongs only to security, integrity, multi-user isolation, or runtime-stability needs that cannot be safely enforced in the browser.
- If backend work is needed and the user did not explicitly ask for it, ask permission first and state the narrow backend change required.
- Implement only what the user explicitly asked for; do not invent new features, cleanup behavior, policies, or product changes without asking.
- Keep implementations lean, readable, and reusable; prefer existing module boundaries, deterministic discovery, explicit contracts, and ES module syntax.
- Do not keep compatibility shims, alias paths, mirrored implementations, or generated artifacts unless the user explicitly asks for them.
- Do not add tracked scratch, temporary, generated binary, staged release, or hidden throwaway repo content unless the user explicitly asks for a durable checked-in fixture.

## Child DOX Index

- `/habitat/AGENTS.md` - habitat/ is the CA 2.0 container habitat (ca2 branch line only; the owner's recorded exception to the browser-first preference above).
- `/app/AGENTS.md` - app/ is the primary Constellation Agent runtime.
- `/commands/AGENTS.md` - commands/ contains CLI command modules used by space.
- `/packaging/AGENTS.md` - packaging/ contains native app hosts and the packaging surface around them.
- `/server/AGENTS.md` - server/ is the thin local infrastructure runtime.
- `/tests/AGENTS.md` - tests/ owns repo-level verification harnesses and evaluation fixtures

Top-level project docs (not subtree contracts):

- `/PROJECT-THESIS.md` - binding scope decision and the editions model.
- `/ROADMAP.md` - product tiers: shipped, selected, in progress, exploring.
- `/PLAN.md` - live execution board: phase state, lane composition, gates, owner queue.
- `/ISSUES.md` - upstream issue ledger mapped against fork work state.
- `/DESIGN-PHILOSOPHY.md` - borrowed design principles with their code anchors.
- `/ANALYSIS-space-agent-reference.md` - architecture and philosophical analysis of the upstream baseline.
- `/FORK.md` - fork charter and provenance.

These are public documents: they carry no personal hostnames, private-network
addresses, tunnel identifiers, credentials, or maintainer identity. Local
operational notes stay out of the repository.

# Safety Model

Constellation Agent's safety is architectural, not advisory:

- **Key custody.** The provider key lives in the private L2 `.service/`
  corner and is readable only by the backend. No API returns it; no
  module, tool, or sandbox ever sees it. Surfaces that report provider
  state return the host and a "stored" flag — nothing else exists to
  leak.
- **The gate is below the hooks.** Module hooks can shape a turn;
  they cannot approve one. Gate decisions, trail integrity, and key
  custody are core-only.
- **The backend never holds the Docker socket.** Only the runner
  sidecar does, behind a fixed policy: one sandbox image, non-root,
  all capabilities dropped, network off, declared outputs only.
- **Confined surfaces.** The file explorer's reads resolve inside
  the selected layer or not at all — traversal and symlink escapes
  read as "not found". Module server halves run behind a restricted
  loader (broker + own files only) with per-module confined storage.
- **Versioned self-modification.** Private L2 state and editable
  product L1 source are separate git repositories under one
  serialized chain. Private changes commit directly; product edits
  initialize and validate in a candidate and activate as one commit. L0 is
  read-only CA runtime, L2 never enters the product repo, and
  product history exports only as an audited bundle for human PRs.
- **Doors.** LAN and tailnet binds only; no public ingress; the
  runner publishes no ports.
- **Shell participation is not extra reach.** App, Settings, widget,
  command, menu, status, and context contributions run under the same
  brokered API and module isolation as any other surface. Context
  summaries carry only provider-published text and permitted same-module
  command ids; Agent shell tools use the same safe/gated contract and
  loaded-app registry as pointer actions.

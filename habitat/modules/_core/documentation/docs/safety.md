# Safety Model

Constellation Agent's safety is architectural, not advisory:

- **Key custody.** The provider key lives in L1's service corner,
  readable only by the backend. No API returns it; no module, tool,
  or sandbox ever sees it. Surfaces that report provider state return
  the host and a "stored" flag — nothing else exists to leak.
- **The gate is below the hooks.** Module hooks can shape a turn;
  they cannot approve one. Gate decisions, trail integrity, and key
  custody are core-only.
- **The backend never holds the Docker socket.** Only the runner
  sidecar does, behind a fixed policy: one sandbox image, non-root,
  all capabilities dropped, network off, declared outputs only.
- **Confined surfaces.** The file explorer's reads resolve inside
  the writable layer or not at all — traversal and symlink escapes
  read as "not found". Module server halves run behind a restricted
  loader (broker + own files only) with per-module confined storage.
- **Versioned self-modification.** The layer's module and space
  trees are a git repository. Every agent change is a commit with a
  message; Time Travel reads the history, and reverting is itself a
  gated agent action — never a silent undo.
- **Doors.** LAN and tailnet binds only; no public ingress; the
  runner publishes no ports.

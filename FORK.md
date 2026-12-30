# Constellation Agent — Provenance

Constellation Agent is an independent project forked from
[agent0ai/space-agent](https://github.com/agent0ai/space-agent) and maintained at
[IconicFinesse/constellation-agent](https://github.com/IconicFinesse/constellation-agent).
The fork credit and the original MIT notice in [`LICENSE`](LICENSE) stay in place.

## Two generations, one source of record

- **CA 2.0 (`habitat/`) is the living product.** It rebuilds Constellation Agent
  around a Debian container habitat: a TypeScript backend engine, a thin web
  window, modules all the way down, an editable L1 product layer, and private
  L2 state. It remains on the Space Agent lineage and records its builds in
  [`habitat/AGENTS.md`](habitat/AGENTS.md).
- **CA v1 (`legacy/v1/`) is the preserved browser-resident fork.** Its original
  fork charter — thesis, upstream baseline, remotes, divergence policy,
  verification floor, and update flow — is preserved verbatim at
  [`legacy/v1/FORK.md`](legacy/v1/FORK.md). Those rules apply to the archived
  v1 subtree, not to the CA 2.0 product at the repository root.

`main` is the single source of record for both generations. See
[`AGENTS.md`](AGENTS.md) for repository rules and
[`legacy/v1/PARITY.md`](legacy/v1/PARITY.md) for the source-backed capability
comparison. Archiving v1 preserves its complete source, history, release tags,
native packaging, and tests; it does not declare v1's unported capabilities
abandoned.

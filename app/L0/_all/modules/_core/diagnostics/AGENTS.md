# Diagnostics

## Purpose
The engine-observability surface for Constellation Agent (v1.6): a routed page that makes the engine turn log legible — what each Tier 1 turn did, what stalled, what was held and how the consent question ended, and which provider host answered each model call. It exists so a freeze, an error or a missing action can be answered from evidence instead of SSH and raw JSONL. Shipped as a standard view module in `_all` (the data it reads is the signed-in user's own session trail through an authenticated API); it is not admin-gated at the module level.

## Ownership
- This module owns its view, store, styles, panel manifest, and README.
- The telemetry itself is NOT owned here: the record model belongs to `_core/framework/js/engine-swap/turn-log.js` (client writer) and `server/api/engine_log.js` (validator + ring buffer). This module only reads and derives.

## Local Contracts
- Route: `#/diagnostics`; store name: `diagnostics`; module version is `MODULE_VERSION` in `store.js`, shown in the meta chips and footer.
- Data: `space.api.engineLogRead({ limit })` only — the authenticated engine-log read. Default limit 200, maximum 500 (the server's ring size). No new server endpoints, no direct file access to the log.
- Derivation lives in `turns.js`, a dependency-free pure module beside `store.js`: `mergeTurnLogRecords(records, total)` pairs `started`/`finished` records by `turnId` (newest first), derives an orphan `started` (no `finished`) as outcome `stalled` with `orphan: true`, joins held dispatches to `hold-released` steps in stream order, and computes summary stats. `filterTurnRows` applies the outcome filter (the `stalled` word covers orphans AND finished `stalled` outcomes, because an orphan's derived outcome IS `stalled`) and the tool-name/model text search. The store must not re-derive any of this.
- Usage is nullable and stays nullable: a field the provider did not report renders as "not reported", never 0. That distinction is load-bearing (it is the turn log's own rule).
- Service tab: app version/commit come from `space.config` (`SPACE_APP_VERSION` / `SPACE_APP_COMMIT` page-shell metas). Per-surface model + endpoint HOST are read from `~/config/onscreen-agent.yaml` and `~/config/admin-chat.yaml` via `space.api.fileRead`. ONLY the `api_endpoint` and `model` lines are extracted. The `api_key` field is never parsed, never copied into store state, never rendered, never logged.
- Panel manifest: `ext/panels/diagnostics.yaml` (icon `analytics`, a name in the shipped Material set).

## Work Guidance
- Keep the module self-contained and read-only: it never writes app files, never calls a mutating API, and loads no external assets.
- All dynamic strings render through Alpine `x-text`; record-derived text (including the one bounded provider error string a `turn-error` step may carry) is never inserted as raw HTML.
- Styles are module-local under the `dg-` prefix and follow the shared glass treatment (no box-shadow/text-shadow depth); shared primitives come from `_core/visual/index.css`.
- If the turn-log record model changes (new step type, new field), update `turns.js`, the step rendering in `view.html`/`store.js`, and this file in the same change — the vocabularies move in lockstep with `turn-log.js` and `engine_log.js`.

## Verification
- `tests/diagnostics_turns_test.mjs`: the pure merge — started/finished pairing, orphan detection, the holds join (confirm/deny/cancel releases, a release whose hold scrolled off), stats, and the filter (the `stalled` word matching both stall shapes).
- Live check: open `#/diagnostics` after a few agent turns — the battery turns list with correct outcomes; a held delete shows its hold + release + approver + wait in Holds; killing a tab mid-turn leaves an orphan badged stalled.

## Child DOX Index
- None.

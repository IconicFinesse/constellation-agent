---
name: Engine Diagnostics
description: Read the engine turn log to answer what a turn did — freezes, errors, stalls, holds
---

Use this skill when the user reports a freeze, a stall, an error, or an action that did not happen — or asks "what just happened?" about a recent turn. Query the trail BEFORE speculating: the engine records what it did, and the record outranks a plausible story.

## How to read the trail

From `run_code`, read the most recent records through the same authenticated API the Diagnostics page uses:

```js
const trail = await space.api.engineLogRead({ limit: 50 });
return { total: trail.total, records: trail.records };
```

Records come back newest-LAST, and the log is a ring of the last 500 records. A wider window is `engineLogRead({ limit: 500 })`. The Diagnostics page (`#/diagnostics`) shows the same data if the user wants to look with you.

## The record model

- Every Tier 1 turn writes TWO records sharing one `turnId`: a `status: "started"` snapshot before the first model call, and a `status: "finished"` record when the turn settles. Pair them by `turnId`.
- A `started` record with NO matching `finished` is an ORPHAN: the turn wedged, or its tab died, before it could report. **An orphan is the stall signature** — report it as a stalled turn, with its start time, model and tier.
- Finished outcomes: `answered`, `display-refused` (the turn's own text claimed display-only, so its calls were refused), `error`, `held` (a destructive call is waiting for consent), `iteration-cap`, `stalled` (the no-progress watchdog ended it), `stopped` (the user stopped it).
- Steps inside a finished record, in order: `assistant-turn` (one per model call — carries `durationMs` as latency, plus `providerHost` and `httpStatus` when the transport reported them), `dispatch` (tool name, `status`, argument/result byte sizes — never the values), `hold-released` (a held call was released: `actor`, `waitMs`, and the gated call's final `status`), `display-claim-refused`, `incomplete-arguments-refused`, `stalled` (watchdog: `silenceMs` / `windowMs`), `turn-error` (the provider's own error text, truncated).
- A held call shows as a `dispatch` step with `status: "held"` in the turn that asked, and its `hold-released` step lands in the record of the turn that executed it after consent. A deny or cancel leaves a short record whose only step is the `hold-released`.
- `usage` counts are NULLABLE. `null` means the provider reported nothing — a different fact from zero. Never read a `null` count as 0, and never total across a `null`.

## Reporting discipline

- Cite the turn: its time, its outcome, and the step evidence ("the 14:02 turn ended `held` on `file_delete`; you approved it after 41 s and it executed `ok`").
- Answer from the trail only. Never claim an action happened that the trail does not show — if there is no dispatch step for it, it did not run, whatever the reply text said.
- If the trail has no record of the moment the user means, say so plainly (it may have scrolled out of the 500-record ring, or the turn ran on the legacy text path, which writes no records) instead of filling the gap with a guess.
- The log is content-free by design: it cannot tell you what a message SAID, only what the engine DID. Do not promise content it does not carry.

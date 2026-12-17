# Agent — module notes

## Purpose

The chat surface: the agent as a citizen of its own app (v1's
onscreen_agent, ported). One module, two mounts — this routed mount now,
the overlay mount in Step 8. It owns the conversation UI; the engine,
sessions, and trail stay core.

## Surfaces

- View: session bar (picker + new), thread, composer.
- Store: streams turns over the brokered `api.stream`, paints the live
  preview, and re-renders from the session record when the turn settles.
  Settled state wins — the stream is a preview, never the record.
- Seams opened: none yet. Contributions made: none.

## Contracts

- Tool chips read the backend's typed event fields (`tool`, `status`,
  `approved`). The pre-Step-7 field names (`name`/`ok`/`decision`) are a
  known historical bug — never reintroduce them.
- Holds decide through the core endpoint with `{ approved: boolean }`.
- Context seams ride `localStorage`, read at send time: `ca2-space`
  (the open space's id → `spaceId`) and `ca2-bench` (Starforge's
  active bench → `benchId`). The Starforge page sets/clears
  `ca2-bench`; the core adopts the bench's own session and primes
  the turn server-side.

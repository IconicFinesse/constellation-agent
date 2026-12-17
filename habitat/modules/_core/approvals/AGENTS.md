# Approvals — module notes

## Purpose

The consent queue as a module: gated tool calls park here until the admin
decides. Two surfaces over one record — the full view and the dashboard
panel — sharing `queue.ts` so they can never disagree.

## Surfaces

- View: the full queue (polls every 2.5 s while mounted).
- Panel: `dashboard-main`, `data-order` 10, store `panel.ts` — glance
  count + in-place decisions.
- Decisions go through the core endpoint with `{ approved: boolean }`.
  The module holds no queue state of its own; every render re-reads.

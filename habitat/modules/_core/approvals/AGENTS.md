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
- OS-fit (0.116.0): `shell.commands` declares `open` and `refresh`
  (event `approvals.refresh`); the view has a Refresh button and a
  styled empty state (`style.css`, `.approvals-empty`); the store
  publishes the `approvals` context summary with the pending count and
  clears it on unmount. Auto-refresh stays at 2.5 s while mounted;
  there are still no bulk decisions.
- Visual polish (0.118.0): the empty state gains a mint `task_alt` mark,
  stronger dashed border and solid-surface fill, a scannable title above
  its note, and the page heading is larger and left-aligned with the card.

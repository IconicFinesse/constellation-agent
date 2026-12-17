# _core/time-travel — module notes

The Time Travel page (Phase 3 Step 6): the writable layer's git
history as a first-class surface — commit list, per-commit files and
diffs, per-file history — over the core's versioning reads
(`/api/versioning/log|file|commit/:hash`, `backend/src/versioning.ts`).

- **Read-only in this phase, by the plan.** Reverting a change is an
  agent action through chat, where it passes the consent gate and
  lands in the trail like every other write. A UI revert button
  would need its own gate design; it is not smuggled in here.
- Diff rendering is textContent-only, line-classed (+ green / − red /
  context dim). Diffs cap at 60 KB server-side.
- v1's time_travel reached further (live layer file states); 2.0's
  page covers the versioned trees — modules/ and spaces/ — which is
  where agent self-modification actually happens.

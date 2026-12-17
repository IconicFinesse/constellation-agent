# _core/file-explorer — module notes

A read-only browser over the writable layer (Phase 3 Step 5), through
the core's confined file surface (`GET /api/files`, `/api/files/read`
in `backend/src/files.ts`).

- **Read-only is the 2.0 contract, deliberately narrower than v1's**
  full file manager: writes in 2.0 ride the agent's gated tools, so
  the explorer never needs a write door. If a write surface is ever
  proposed for this module, it goes through the consent gate design,
  not around it.
- Confinement lives in the backend (paths resolve inside L2 or read
  as not found; symlink escapes included). This module just renders
  what the surface returns — file contents via textContent only.
- Previews cap at 200 KB with a truncation note; binary files are
  named, never rendered.

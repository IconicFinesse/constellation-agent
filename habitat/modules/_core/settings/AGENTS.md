# _core/settings — module notes

The settings home (Phase 3 Step 7): Profile, Provider, Engine.

- **Profile** reads/writes the L2 profile record (`/api/profile`,
  `backend/src/profile.ts`) — display name + about. Phase 4's memory
  and identity work builds on that record.
- **Provider** moved here from admin at this step, unchanged in
  behavior: status from `/api/admin/provider` (host + stored flag),
  key entry posts to `/api/admin/provider-key` and is never read
  back, test call via `/api/test/call`.
- **Engine** is read-only facts from `/health`.
- Admin keeps Status / Sessions / Modules / Trail — the stable
  troubleshooting surface, per Brauk's Step 2B direction that admin
  stays lean and stable.

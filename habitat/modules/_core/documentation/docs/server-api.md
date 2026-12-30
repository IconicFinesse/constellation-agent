# Server API

Every route sits behind the admin session except `/health`,
`/api/auth/login`, and first-run `/api/auth/setup`. Bodies are JSON
unless noted. Errors are `{ ok: false, error }` with a 4xx status.

## Session and system

| Route | Method | Purpose |
| --- | --- | --- |
| `/health` | GET | Liveness + image version + phase marker |
| `/api/auth/change-password` | POST | Verify current, set new, rotate all sessions out |
| `/api/profile` | GET / POST | The admin account/display profile (merging writes) |
| `/api/identity` | GET | Both private identity documents (`{ files, maxChars }`) |
| `/api/identity/soul` · `/api/identity/user` | POST | Save one identity document `{ content }`; exact text, capped at 16,000 characters |
| `/api/trail` | GET | Recent trail records (`?limit=`) |
| `/api/holds` | GET | Tool calls waiting at the consent gate |
| `/api/holds/:callId/decide` | POST | Approve or deny a held call |
| `/api/commands` | GET | The slash-command catalog (0.101.0) — `{ commands: [{ name, args?, summary, kind, module? }] }` |

## Provider

| Route | Method | Purpose |
| --- | --- | --- |
| `/api/image/<path>` | GET | A layered image file (PNG/JPEG/WebP) with its content type — the chat's picture route; the login cookie authenticates the browser's `<img>` |
| `/api/admin/provider` | GET | `{ configured, host, model, providerUrl, vision }` |
| `/api/admin/vision` | GET | Effective dedicated-vision view (`{ ok, mainVision, dedicated: { enabled, configured, model, providerHost, contextWindow, defaultContextWindow }, active }`; 0.107.0) |
| `/api/admin/provider-key` | POST | Replace the provider key (write-only) |
| `/api/admin/provider-config` | POST | Set endpoint URL, model, the vision flag, and/or the context window in tokens (service-corner override) |
| `/api/test/call` | POST | One small real model call with timing |

## Chat and files

| Route | Method | Purpose |
| --- | --- | --- |
| `/api/chat` | POST | One turn, streamed as SSE (`message`, optional `spaceId`, `benchId`, `attachments`; `command: 'nudge'` starts a slash-command turn — 0.101.0, see engine-and-trail) |
| `/api/sessions` | GET | Session ids |
| `/api/sessions/:id` | GET | One session's history |
| `/api/sessions/:id/compact` | POST | Force compaction now (0.101.0) — runs compactHistory with the threshold bypassed; `{ ok, changed, note }` |
| `/api/files` | GET | List a directory — paths are layer-prefixed (`L1/…` product, `L2/…` private, `L0/…` runtime); empty lists all three |
| `/api/files/read` | GET | Read a text file, any layer (`?edit=1` for the 1 MB editor read) |
| `/api/files/write` · `delete` | POST | Private L2 writes stay direct; product L1 paths are routed through validated changesets; L0 is refused. Folder rename/copy/mkdir are L2 operations |
| `/api/files/download` | GET | A file raw, or a folder as ZIP, either layer |
| `/api/uploads` | POST | Chat attachments into `uploads/` |

## Modules, spaces, memory, skills

| Route | Method | Purpose |
| --- | --- | --- |
| `/api/modules` | GET | The module index (status, layers, tools, widgets, hooks, shell presentation including `context` providers) |
| `/api/shell/intents` | GET | Connected window polls `?since=` for queued Agent shell list/open/run intents (in-memory; never a data write) |
| `/api/admin/modules/rescan` | POST | Re-discover modules |
| `/api/admin/modules/:author/:name/presentation` | GET | Private module presentation view: `{ ok, id, title, app, launcher, editable: true, commands: [{ id, title, visible, enabled }], note? }` (effective defaults; `note` explains a legacy manifest without an explicit `shell` block). Shipped `_core` is 403; unknown/missing manifest is 404 |
| `/api/admin/modules/:author/:name/presentation` | POST | Patch `{ app?, launcher?, commands?: { <commandId>: { visible?, enabled? } } }` for a private module's `module.yaml` only — validated, atomic, versioned as `module presentation edited`, rescanned. Returns the updated presentation fields plus `module` (current index entry) and `loaded`. Bad patch/known-field/command/type failures are 400; shipped `_core` is 403; unknown module or missing manifest is 404; traversal/invalid ids are 400 |
| `/api/modules/:author/:name/kv/:key` | GET / PUT / DELETE | A module's own key-value state (0.78.0; behind `host.storage` — keys `^[a-z0-9][a-z0-9._-]*$` ≤128 chars, values JSON ≤64 KB; GET of a missing key is 404) |
| `/api/dashboard/layout` | GET / PUT | The Desktop layout record (v2; legacy v1 migrates on first read) + the widget registry (PUT validates against registry/config/app registries; there is no DELETE — the Desktop is not disposable) |
| `/api/dashboard/layout/restore-starter` | POST | Write the starter layout (itself a versioned write) |
| `/api/admin/modules/:author/:name` | DELETE | Remove a writable-layer module |
| `/api/spaces` | GET / POST | List / create spaces |
| `/api/spaces/:id` | GET / POST / DELETE | Read versioned surface/layout model / rename, instructions, icon-color meta / remove space |
| `/api/spaces/:id/mode` | POST | Set layout mode (`canvas`/`focus`/`tiling`) and optional focused surface |
| `/api/spaces/:id/focus` | POST | Set/clear the focused surface instance |
| `/api/spaces/:id/surfaces` | POST | Add/update a surface instance (app / module-widget / space-native-widget; singleton rules enforced) |
| `/api/spaces/:id/surfaces/:instance` | DELETE | Remove a surface instance (native widgets also delete their widget file) |
| `/api/spaces/:id/surfaces/:instance/presentation` | POST | Set presentation title/minimized or config for one instance |
| `/api/spaces/:id/layout` | POST | Replace Canvas placements only (Focus/Tiling placements untouched) |
| `/api/spaces/:id/order` | POST | Widget order |
| `/api/spaces/:id/widgets/:wid` | GET / POST | Compiled widget / upsert widget |
| `/api/spaces/import` | POST | A space export ZIP becomes a space; understands schema v1/v2, refuses future versions |
| `/api/memory` | GET | Canonical memory files and entries |
| `/api/skills` | GET | The skills catalog (front matter only) |

## Versioning

| Route | Method | Purpose |
| --- | --- | --- |
| `/api/versioning/log` | GET | Commit list (`?detailed=1` adds files; `?scope=private\|system\|all`) |
| `/api/versioning/commit/:hash` | GET | One commit's diff (`?scope=`) |
| `/api/versioning/preview-travel` · `preview-revert` | GET | What an operation would change (`?scope=`) |
| `/api/versioning/travel` · `revert` | POST | Execute on one scope; system changes stage and validate first |
| `/api/system/status` | GET | Product release/live/seeded state, changed paths, local commits, recovery |
| `/api/system/diff` | GET | Release or local product diff (`?scope=release\|local&module=`) |
| `/api/system/request-update` · `defer-update` | POST | Apply pending product release on next start, or keep local and defer it |
| `/api/system/take-shipped` · `reset-module` | POST | Replace one `_core` module from the offered target, or reset to accepted |
| `/api/system/reset-all` | POST | Recoverable product commit restoring all L1 trees to accepted |
| `/api/system/export` | GET | Audited product git bundle download (no L2 data) |

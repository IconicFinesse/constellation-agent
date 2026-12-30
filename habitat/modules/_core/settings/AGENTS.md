# _core/settings — module notes

The settings home (Phase 3 Step 7; Fidelity Step 8 restored v1's
user page in this frame).

- **Layout:** v1's two-column shell — the sticky identity card
  (Account badge, big display name, @handle, summary, Groups /
  Managed Groups chips) beside the form column. The profile record
  (`/api/profile`, `backend/src/profile.ts`) gained `handle` at
  Step 8; writes merge, the handle is sanitized server-side. Groups
  show v1's dashed "None" chip: a single-user habitat has no groups,
  and the card says so rather than faking data.
- **Identity (0.106.0):** Agent soul and About Brauk cards edit the two
  private documents through `/api/identity` and `/api/identity/:kind`.
  Each is independently dirty-gated with Reload, status, and a 16,000-character
  counter; oversize disables Save client-side and the backend refuses it as
  well. Soul is stable-prefix context and user is transient context before
  memory — both read once per turn. Existing Profile fields and
  `profile.json` stay account/display metadata and never synchronize into
  identity. See `docs/identity.md`.
- **Password:** the card posts to `/api/auth/change-password`. The
  backend verifies the current password, replaces the hash, and
  rotates the token secret — every session signs out, this one
  included; the page notes it, then reloads into the login.
- **Provider:** status from `/api/admin/provider` (now including the
  full `providerUrl`); endpoint + model are editable and post to
  `/api/admin/provider-config` — they persist as a service-corner
  override (`.service/provider-config.json`, layered over config.json
  at load) and apply from the next turn. The vision checkbox rides the
  same form and the same save (0.83.0), but it declares only that the **main**
  model accepts images. Dedicated image routing is a separate private
  Model Manager record (`visionEnabled`, `visionProviderUrl`, `visionModel`,
  `visionContextWindow` in L1 `config.json`, fresh-read next turn) that
  activates only while this main checkbox is off. See `docs/vision-routing.md`.
  The context-window field rides the same form and save (0.86.0): the
  model's true token limit, machinery behind it this time — the
  engine's compaction (backend/src/compaction.ts) keeps long sessions
  inside it; 0 disables compaction. The KEY still lives in
  `.service/provider.json` and is write-only via
  `/api/admin/provider-key`, never read back. **Never name an
  override file `provider.json` — that is the key's file, and
  `storeProviderKey` rewrites it wholesale.** Test call via
  `/api/test/call`.
- **Form behavior (v1):** saves are disabled until the form is
  dirty, Profile has a Reload, status lines are toned (success
  #9ce3b2, error #ff9eab), buttons are 34px / 10px radius.
- **Engine** is read-only facts from `/health`.
- **Module settings (0.108.0):** Settings renders the `Module settings`
  card from loaded modules' `shell.settings` declarations in `order` then
  module/pane title order. It owns the heading/description chrome and
  calls `host.shell.mountSettingsPane(body, ownerId, paneId)` per pane;
  the host mounts the pane with the CONTRIBUTOR'S view/store, CSS, and
  brokered API. Pane unmounts are collected and run with Settings; a
  failing pane is replaced by its error line locally, never blanking the
  page. Reference's `reference` pane is the working example.
- Admin keeps Status / Sessions / Modules / Trail — the stable
  troubleshooting surface, per Brauk's Step 2B direction that admin
  stays lean and stable.
- v1's LLM-dialog extras (max tokens, prompt-budget ratios, params
  YAML) are deliberately absent: the 2.0 engine has no such knobs,
  and a control without machinery behind it is fabrication.

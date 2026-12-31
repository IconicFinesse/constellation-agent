# _core/settings — module notes

The settings home (Phase 3 Step 7; Fidelity Step 8 restored v1's
user page in this frame).

- **OS-fit (0.119.0):** `shell.commands` declares `open`, `provider`
  (`?page=_core%2Fsettings%3Aprovider`), `about-agent`
  (`?page=_core%2Fagent-page%3Aabout`) and `refresh` (`settings.refresh`
  reloads the registry); `shell.menus` adds the Settings menu and
  `shell.context` declares the `settings` provider naming the current
  page and category (with error/empty states) and
  open/provider/about-agent/refresh actions; cleared on unmount.
- **Contributed panes (0.118.0):** module-owned Settings panes mount in
  the content column with their owner's brokered API (`_core/agent-page:about`
  is the About Constellation Agent reference pane now — it is no longer an
  app route). Nav rows drop the owner subline when it merely repeats the
  title (or for the Settings host's own panes); the pane meta line follows the
  same rule, so contributed panes keep their owner only when it adds meaning.
- **Visual polish (0.118.0):** the content surface is stronger
  (`rgba(12, 21, 36, 0.46)`) to reduce starfield bleed, and disabled buttons
  keep readable label/border contrast instead of vanishing at .45 opacity.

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
- **Module settings (0.108.0; split host pages 0.109.0):** Settings is a
  searchable, categorized host shell (`view.html`/`store.ts`) that renders
  every declared `shell.settings` page/contribution from
  `host.shell.listSettings()` in a category sidebar with search. Core pages
  are themselves declared panes in `settings/module.yaml`: Profile
  (`page-profile.*`), Agent soul (`page-identity-soul.*`), About Brauk
  (`page-identity-user.*`), Password (`page-password.*`), Provider
  (`page-provider.*`), Engine (`page-engine.*`), each with its own view and
  store (shared DOM helpers in `settings-ui.ts`). Settings owns navigation,
  category grouping/order, search, page header, active-page mounting, and
  failure display. Selection uses stable hash queries
  `#/m/_core/settings?page=<owner>:<pane>`; `host.shell.openSettings()`
  targets the same route. The host mounts every pane with the CONTRIBUTOR'S
  view/store, CSS, and brokered API; old mounts unmount before new ones; a
  failing pane is replaced by its error line locally, never blanking the
  page. Reference's `reference` pane is the working non-Settings example.
  Module panes without `category` default to `Modules`; keywords feed
  Settings search. No cross-store access: each page uses its own API.
- Admin keeps Status / Sessions / Modules / Trail — the stable
  troubleshooting surface, per Brauk's Step 2B direction that admin
  stays lean and stable.
- v1's LLM-dialog extras (max tokens, prompt-budget ratios, params
  YAML) are deliberately absent: the 2.0 engine has no such knobs,
  and a control without machinery behind it is fabrication.
- Narrow layout (0.115.0, OS-6): at ≤800px `.settings-nav` wraps
  (`flex-wrap: wrap; overflow: visible`) and items stay
  `flex: 0 0 auto; max-width: 100%`, so every pane title (including
  "Reference pane") stays fully legible without a clipped horizontal
  scroller. Keep the wrap when changing the sidebar.
- **0.120.0 scroll reset + sticky chrome (2026-12-31):** `selectPage`
  calls `window.scrollTo(0, 0)` before unmounting the previous pane so a
  scrolled pane never carries its scroll into the next page. The
  identity card and sidebar stick below the menu bar
  (`top: calc(var(--os-bar-height, 38px) + 0.75rem)` instead of `1rem`)
  and `.settings-root` keeps a small bottom pad while the shell stage
  reserves dock clearance.

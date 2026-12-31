# Agent — module notes

> **Product source** — this module's live fork is now part of the
> shipped `_core/agent` baseline. It is edited in place at
> `L1/modules/_core/agent/` through validated product changesets, not
> forked or shadowed in private state. The L1 sections below remain
> its current contract; L0 is read-only recovery.

## Purpose

The chat surface: the agent as a citizen of its own app (v1's
onscreen_agent, ported). One module, two mounts — this routed mount now,
the overlay mount in Step 8. It owns the conversation UI; the engine,
sessions, and trail stay core.

## Surfaces

- View (routed): session bar (picker + new), thread, consent bar,
  composer, footer (model · history tokens · context chip · settings/
  about/reset).
- Citizen view (`citizenView: citizen.html`, surface `citizen`): the
  floating presence — avatar, compact mode (bubble + composer pill),
  full panel — mounted by the host into a chrome-less root. The shell
  mounts it at boot (visual-parity batch 5: v1's agent is simply
  present; the click-to-install launcher is retired, and the root is
  a fixed, click-through layer above the stage so the stage can
  never eat the citizen's clicks). State
  (position, dock, mode, hidden edge, panel height, panel width, hint)
  persists in localStorage `ca2-agent-presence`; the session id is
  shared with the routed mount via `ca2-agent-session`. The visual-parity pass
  (2026-12-17) gave the citizen v1's dock form: rest docked
  bottom-left (presence record v2 — older records reset once to the
  v1 defaults), the compact bar carries grip + "Ready." status +
  "Message Constellation" + teal send + actions, the panel head is
  figure + Constellation + status with expand/close (session picking
  lives on the routed page only), and the panel composer carries the
  footer as its bottom row.
- Store: streams turns over the brokered `api.stream`, paints the live
  preview as chronological segments (text runs + execution cards in
  event order), and re-renders from the session record when the turn
  settles. Settled state wins — the stream is a preview, never the
  record.
- Context logic (`context.ts`, added 2026-12-20): pure helpers for the
  context window display — `buildContextInfo` derives the breakdown from
  the prompt snapshot + session history + trail, `buildContextDisplay`
  builds the footer chip and its detail popover.
- Citizen behaviour (`citizen.ts`, split out 2026-12-29d): presence
  load/save, the slash-command palette (`attachCommandPalette`) and
  `setupCitizen` (drag, edge-hide, peek, panel geometry, resize grips)
  live here. `store.ts` keeps the chat surface and calls `setupCitizen`
  through the `CitizenSurface` shape. `store-citizen.ts` is still the
  manifest store entry: it wraps the base store and positions the
  compact column.

- **Chrome-aware placement (0.109.0):** `citizen.ts` reads
  `host.shell.chrome()` for the Menu Bar top inset and Dock bottom inset
  (panel availability and keep-on-screen clamp), replacing the direct
  `.menu-bar` DOM lookup. Citizen still never queries other modules' DOM.

## Contracts

- Tool chips read the backend's typed event fields (`tool`, `status`,
  `approved`). The pre-Step-7 field names (`name`/`ok`/`decision`) are a
  known historical bug — never reintroduce them.
- Stream events are the typed TurnEvent names: text arrives as
  `assistant-delta` (a `delta` listener sat dead from Phase 2 until
  Fidelity Step 3 — the settled re-render masked it), outcomes as
  `turn-end`. Execution cards pair settled calls with their results by
  `tool_call_id`; live cards carry status only and fill in at settle.
- Markdown renders through `host.markdown.render` ONLY (the host's
  one renderer since 0.78.0; the module-local markdown.ts is retired):
  sentinel-escape before `marked`, restore after, unsafe link targets
  stripped. Never assign model text to innerHTML by another path.
  This includes the compact reply preview (2026-12-27b): its body is a
  `host.markdown.render` element, never `textContent`/innerHTML.
- Holds render in the consent bar (the action named, from /api/holds'
  args), never as anonymous chips.
- Attachments: files upload via POST /api/uploads (the admin's hands),
  ride the chat payload as refs, and are recorded on the user history
  entry; the agent reads them with its own gated tools.
- Sends during a running turn QUEUE (v1 behavior) and fire in order at
  settle; they never preempt and never vanish.
- Holds decide through the core endpoint with `{ approved: boolean }`.
- Citizen positioning is AVATAR-anchored (checkpoint fix, 2026-12-17):
  the cluster box changes width when the dock flips or the panel opens,
  so placement goes through the avatar's box (`avatarBox` →
  `moveAvatarBoxTo`), mode toggles re-anchor the avatar to its
  pre-toggle spot, and `apply()` ends with a keep-on-screen clamp.
  Edge-hide engages only from compact mode, decided by the POINTER's
  drop position (within 10px of the left/right/top edge) — the clamp
  holds the avatar's own rect off the edge on the dock side, so the
  rect can't carry the intent. Never during a full-mode drag.
  (2026-12-29d: the snap zone is `EDGE_SNAP = 16px` on all four edges,
  plus a quick outward flick from within `FLICK_DIST = 48px`; the
  pointer decides and the same rule stays compact-only.)
- Context seams ride `localStorage`, read at send time: `ca2-space`
  (the open space's id → `spaceId`) and `ca2-bench` (Starforge's
  active bench → `benchId`). The Starforge page sets/clears
  `ca2-bench`; the core adopts the bench's own session and primes
  the turn server-side.
- Layout: the frame is document-flow since Fidelity Pass Step 2, so
  the routed root bounds itself (`height: calc(100dvh - clearance - 40px)`
  in style.css) and the thread pane scrolls internally. The overlay
  mount's height comes from the shell's overlay container instead.
- **Compact reply preview (2026-12-27b):** the bubble is a dark glass
  card (`.citizen-compact` owns the 24rem width; the card and the pill
  below it are both `width: 100%`): header (avatar + CONSTELLATION
  label + hide X), body = rendered markdown clamped at 7.5rem with
  `.is-clamped` adding a bottom fade (measured after render with
  scrollHeight > clientHeight, so the fade only appears when there is
  more to read), footer "Open chat ↗" which opens full mode (anchors in
  the preview are swallowed). Hide sets `bubbleDismissed` until the next
  settled reply OR until `#citizen-preview` (the chat-bubble button in
  the compact pill) restores it — `syncPreviewBtn()` shows that button
  whenever a reply exists, the card is hidden, the cluster is in
  compact mode, not edge-hidden, and no turn is running. It never hides
  the pill. The card is shown only in compact mode, not edge-hidden.

## L1 fork — what changed (2026-12-19)

Citizen (floating chat) improvements, all in `store.ts` / `citizen.html`
/ `style.css`:

- **Panel-head drag.** The full panel's `.citizen-panel-head` is a drag
  handle too (buttons in the head keep their clicks). Avatar and pill
  grip keep the avatar-anchored drag; the head uses a plain grab anchor
  so the panel does not jump. Cursor `grab`/`grabbing`, `touch-action:
  none`, `user-select: none` on the head.
- **Escape closes full mode** back to compact and returns focus to the
  avatar. The window `keydown` listener and the `resize` listener
  (`apply()`) are removed in the cleanup returned by `setupCitizen`
  and called from `unmount`.
- **Composer focus on open.** `setMode('full')` focuses `#agent-input`
  (`preventScroll: true`).
- **Status follows the real send state.** `ChatSurface.onBusy` fires
  from `setSendState`; the old `#agent-send` click listener that set
  "Working…" unconditionally (empty send left it stuck) is gone.
- **Throttled markdown live preview.** The live text run is a
  `message-markdown` element rendered through `host.markdown.render`
  at most once per ~140 ms (AUD-PERF-001: per-delta full parse is
  quadratic), and flushed at `dispatch-start`. `.live-text.message-markdown`
  sets `white-space: normal` (the rendered HTML carries its own).
- **Follow only when pinned.** The thread auto-scrolls during streaming
  only while the reader is within 32px of the bottom; scrolling up
  un-pins, returning to the bottom re-pins. The `scroll` listener is
  removed when the turn settles.
- **Cross-mount sync via `host.events`.** Each mount has an
  `instanceId`; `_core.agent.session` (session picked/created) and
  `_core.agent.settled` (turn finished) are emitted with `{ source }`
  and the other mount adopts the session and re-renders from the record
  (`adoptSession` + `resync`). Unsubscribed in `unmount`. A mount never
  reacts to its own events, and a busy mount ignores sync until settle.
- **Width resize.** `#citizen-resize-x` rides the panel's OUTER edge
  (away from the avatar; `.dock-left` → right, `.dock-right` → left) and
  persists `width` in the presence record (default 392, clamp 280..viewport−140;
  superseded by the 2026-12-27 fit — see below).
- **Height grip moved to the TOP edge** (`#citizen-resize` in
  `citizen.html`: `.citizen-resize` is now `top: -8px`, `align-items:
  flex-end`, `margin-bottom: 2px` on the pill; `touch-action: none`).
  Drag UP to grow: the handler inverts dy (`startH + (startY -
  mv.clientY)`). Because the cluster is bottom-aligned with the avatar,
  the handler re-anchors the avatar to its pre-drag rect after every
  height change and re-runs `keepOnScreen()` — the bottom stays put and
  the top edge rises. (The 12-19 caps — 85% viewport, `−140` — were
  replaced on 2026-12-27; see below.)
  Presence record stays `v: 2`; `width` is an additive field — older
  records take the default.

Untouched: stream event names, hold/decide endpoints, attachment flow,
queue behavior, edge-hide rules, session key, routed view.

## L1 fork — context window display (2026-12-20)

Both mounts (routed view and citizen panel) share one footer, so the
display lands in both by construction. Files: `context.ts` (new),
`store.ts` (footer wiring), `style.css` (`.agent-ctx-*`).

- **Collapsed state = a chip in the footer's RIGHT cluster** (after the
  spacer, right before the Settings/About/New-session buttons — the
  floating citizen overlaps the footer's left end on the routed page, so
  the left slot is not usable). Mini stacked bar (34×6) + the percent
  (`4%`). Hover title and aria-label carry the full `~4.5k / 128k · 4%`.
  `aria-expanded` reflects the popover.
- **Clicked state = the detail popover** (`.agent-ctx-panel`), opening
  upward above the chip and anchored to its RIGHT edge (`right: 0`):
  `CONTEXT WINDOW` (uppercase tracked label) + `4.5k / 128k · 4%`
  (tabular numbers); the stacked bar; the legend rows (swatch · label ·
  `~value`) in bar order — Messages & other, Workspace files, Tool
  schemas, Skills catalog, Memory, System instructions; `View context ›`
  (navigates to Admin → Prompt tab: `#/m/_core/admin?tab=Prompt`); a
  divider; `Latest run` with `In X · Out Y · Cached Z` (`—` when the
  trail carries no usage for the session's latest finished turn).
- **Derivation (nothing invented; see context.ts):**
  - Snapshot sections map to categories by name: `Stable prefix` →
    System instructions; `skills catalog` → Skills; `memory:*` →
    Memory; `files` / `dox` / `spaces` / `space:*` → Workspace files;
    everything else (`attachments`, unknown) → Messages & other.
  - Messages & other = non-history section tokens + an estimate of the
    LIVE session history (chars ÷ 4, tool-call name + arguments
    counted — the engine's snapshot history section does not count
    arguments, so a session with tool calls grows the figure modestly).
  - Tool schemas is not in the snapshot; it is derived from the trail's
    FIRST assistant-turn call of the snapshot's turn:
    `tools = firstPromptTokens − (other snapshot sections + history
    estimate at the snapshot's message count)`, clamped ≥ 0; `—` when
    no usage-bearing first call is on record. The residual this
    absorbs (request template overhead) lands in Tool schemas.
  - Window: `contextWindowFor(model)` — `gemini` → 1M, `claude` →
    200k, else 128k. Overridable per browser with localStorage
    `ca2-context-window` (token count; no UI).
  - Latest run: the last assistant-turn call with `promptTokens` /
    `completionTokens` in the session's most recent FINISHED trail
    turn (`In` = prompt_tokens, `Out` = completion_tokens,
    `Cached` = cached_tokens).
  - With no snapshot yet (a session whose first turn hasn't settled):
    no chip is rendered — never a fabricated figure.
- **Behaviour:** footer renders are generation-serialized (existing
  `footerGen`); the extra reads (prompt snapshot, trail) are
  fail-isolated `.catch(() => null)`. The surface remembers the last
  loaded history (`lastHistory`) so a footer re-render without a
  history argument (the post-init `renderFooter()`, the New-session
  button, the settled re-render) still counts the history-derived
  tokens instead of dropping the "Messages & other" row to empty.
  Open state lives in `ChatSurface.contextOpen` so a settle re-render
  keeps the popover open. Outside pointerdown (capture) or Escape
  closes it; the cleanup is stored in `contextCleanup` and released on
  re-render, close, and `dispose()`. The panel is `role="dialog"` and
  its content is all `textContent` (no HTML paths).
- **Deep-link params on the agent route** (convenience over the same
  state the picker and chip produce): `#/m/_core/agent?s=<sessionId>`
  adopts that session; `#/m/_core/agent?ctx=open` starts the context
  card open. Parsed once in `init()` from `location.hash`.
- **Colours** are the data graphic's own constants in context.ts
  (`#4d8dff`, `#ff4d5a`, `#35d07f`, `#f5a524`, `#38d6c9`, `#8b929e`) —
  not kit tokens, because they encode categories (the bar/legend pair
  read the same `CATS` entry).

## L1 fork — panel-top ceiling + dynamic fit (2026-12-27)

Changes in `store.ts` (citizen `setupCitizen`) and `style.css`:

- **`topLimit()`** is the open panel's top collision edge — measured
  from the live `.menu-bar.topbar` rect (`bar.bottom + 8px`, room for
  the grip's 8px overhang). Falls back to `+8` if the bar is absent.
  Compact mode keeps the old `8px` viewport inset (edge-top hide).
  `keepOnScreen()` clamps `cr.top` to `topLimit()`, not 8. The fixed
  caps (`85% viewport`, `window.innerHeight − 140`) are gone.
- **`flip-y` — v1's invert.** While the avatar's center is in the TOP
  half of the viewport, the panel flips vertically so it hangs DOWN from
  the avatar's top edge and keeps its size: `cluster.classList.flip-y` +
  `panel.classList.flip-y` (`flex-direction: column-reverse` → composer/
  footer at the TOP, thread below, panel head at the bottom). CSS also
  moves the height grip to the panel's BOTTOM edge
  (`.citizen-panel.flip-y .citizen-resize { top:auto; bottom:-8px }`) and
  the context popover opens DOWNWARD (`.citizen-panel.flip-y
  .agent-ctx-panel { bottom:auto; top:calc(100% + 10px) }`). The `flipped`
  flag in `setupCitizen` is the single source of truth (mirrors the
  classes).
- **Avatar-box maths (`avatarBox` / `moveAvatarBoxTo`) — layout
  geometry.** The avatar's `citizen-avatar-float` animation moves its
  `getBoundingClientRect()` by several px, which would feed the
  animation into fit/placement math. Box math reads `clusterRect +
  avatar.offsetLeft/Top/offsetWidth/Height` (plus `cx`) instead. All
  re-anchoring (`setMode`, drags, grips) goes through it.
  `clusterOrigin()` (cluster's `getBoundingClientRect()`) gives the
  panel's offset frame in `layoutPanel`.
- **The panel is absolutely positioned inside the cluster**
  (`style.css`: `.citizen-panel { position: absolute }`, base width/height
  are only the pre-JS fallback). The cluster box in full mode is therefore
  just the avatar — panel geometry can never feed back into the avatar
  anchor, and a `dock-left`/`dock-right` flip no longer teleports the
  avatar (the panel's horizontal position is computed, not flexed).
  The cluster's `pointer-events: none` / `> * { pointer-events: auto }`
  contract carries over, so the panel stays clickable outside the
  avatar's box.
- **`computeGeom(snap)` / `layoutPanel({snap, animate})` — continuous
  dynamic fit (replaces the earlier fitPanel + FLIP tween).** The panel's
  `left / top / width / height` are set inline as a pure function of the
  avatar's current box, every pointermove:
  - **vertical blend**: `f = clamp01(0.5 + (midY − avatar.cy) / BAND_Y)`,
    `cy = (avatar.top + avatar.bottom) / 2`. `f = 0` normal (panel sits
    above the avatar: `top = avatar.bottom − height`), `f = 1` flipped
    (panel hangs below: `top = avatar.top`). `BAND_Y = 160px` centred on
    the viewport midline — the top position is `lerp(avatar.bottom −
    height, avatar.top, f)`, so the panel SLIDES to the inverted side
    while dragging (no snap at the midline).
  - **horizontal blend**: `h = clamp01(0.5 + (avatar.cx − midX) /
    BAND_X)`, `BAND_X = 160px`. `h = 0` dock-left (`left = avatar.right
    + 10`), `h = 1` dock-right (`left = avatar.left − 10 − width`);
    `left = lerp(...)`, so a dock side change slides too.
  - **size never blends**: height = `fitDim(p.height, max(availN,
    availF), 240)` where `availN = avatar.bottom − topLimit()`, `availF
    = innerHeight − 8 − avatar.top`; width = `fitDim(p.width,
    max(availL, availR), 280)` where `availL = innerWidth − 8 −
    (avatar.right + 10)`, `availR = avatar.left − 10 − 8`. Size comes
    from the LARGER availability so there is no dip through the blend
    band; it shrinks only when neither orientation has room.
  - **Bounds proof:** both endpoint boxes are inside the viewport (the
    avatar is kept on screen and the fitted size is clamped to the
    available space), and the blended box is the linear interpolation of
    two in-bounds positions with a common size — every intermediate box
    stays inside the viewport. (Verified over an avatar-position grid:
    0 out-of-bounds cases, both the earlier blended-size variant and this
    one.)
  - **During a drag**: `layoutPanel()` (snap=false) — direct, no CSS
    transition; the pointer is the clock, so it tracks tightly and never
    lags or blurs past the borders.
  - **On drop / open / resize**: `layoutPanel({snap: true})` collapses
    any residual midline blend to the nearest orientation; `apply({
    animatePanel: true})` on drop sets a short
    `left/top/width/height 180ms ease` transition (cleared after 210ms)
    so that settle glides. `cancelPanelTransition()` clears it on drag/grip
    start and on panel hide.
  - `setFlip(g.f >= 0.5)` keeps the `flip-y` class in step with the
    blended orientation.
- **`keepOnScreen()`** clamps the cluster (the avatar) to
  `topLimit()/EDGE`; the panel follows from the avatar's position.
- **Grips are orientation-aware and absolute.** Height grip drags from
  the RENDERED size (`panel.offsetHeight`): normal → dy inverted, cap
  `anchorBottom − topLimit()`; flipped → dy normal (drag down to grow),
  cap `innerHeight − 8 − avatar.top`. The width grip reads
  `panel.offsetWidth` and can stretch to the far edge. Both call
  `layoutPanel({snap: true})` (the avatar does not move).
- **Dock class live flip** (cluster `.dock-left`/`.dock-right`) still
  follows the avatar's side on drag; it now only controls the avatar
  mirror and the width-grip edge, since the panel position is computed.
- **History note:** an intermediate version used a time-based FLIP
  transform tween (`translate(dx,dy) scale(sx,sy)` over 220ms). It was
  removed: it lagged the pointer during drags (jitter) and animated
  through out-of-bounds intermediate frames. The geometry-driven absolute
  box above replaced it.

## L1 fork — compact reply preview redesign (2026-12-27b)

The compact-state bubble was a plain white card (`background: #fff`,
`textContent`, 260-char slice) — loud against the dark glass UI, and it
showed raw markdown and cut mid-sentence. Now it is a dark glass card
that reads like the citizen itself. Files: `citizen.html` (bubble
markup), `style.css` (`citizen-bubble*`, `citizen-compact`,
`citizen-hint`, `citizen-preview`), `store.ts` (`updateBubble`,
`syncPreviewBtn`, `onBusy`/`onSettled` wiring, listeners).

- **Markup**: `#citizen-bubble` changed from a single `<button>` (text)
  to a `div` card: `.citizen-bubble-head` (avatar img, `CONSTELLATION`
  tracked label, `#citizen-bubble-dismiss` X), then
  `#citizen-bubble-open` (`role="button" tabindex="0"`: the body
  `#citizen-bubble-body` + footer `.citizen-bubble-foot` "Open chat ↗").
  The X sits outside the open region so a hide never opens the panel.
- **Rendering**: `updateBubble` writes `host.markdown.render(text)` into
  the body (the one markdown path — never innerHTML) and runs a
  `requestAnimationFrame` measure (`scrollHeight > clientHeight + 2`) to
  toggle `.is-clamped`; the fade mask (3.2rem, to 95% opaque at the
  bottom edge) appears only when the body is actually truncated.
  Headings/paragraph margins and code blocks are restyled inside
  `.citizen-bubble-body .message-markdown` to the compact scale (13px,
  tighter rhythm, capped pre height).
- **Width**: the 24rem width moved from `.citizen-pill` to
  `.citizen-compact` (so the card and the pill line up exactly); the pill
  and bubble are `width: 100%`.
- **Behaviour**: `#citizen-bubble-open` click (and Enter/Space) opens
  full mode; anchors in the preview are swallowed (`preventDefault`) so
  a link tap opens the conversation instead of navigating. Dismiss sets
  `bubbleDismissed` (reset when a turn settles). A running turn
  (`surface.onBusy(true)`) sets `bubbleBusy` and hides the stale preview
  so the old answer never lingers over the composer while the next one
  is being made. When the preview appears it hides the first-run hint
  (the card is its own invitation) and re-runs `keepOnScreen()` (a
  dragged, top-anchored cluster can grow upward into the viewport edge).
  Visibility is otherwise unchanged: compact mode only, not while
  edge-hidden, only when a reply exists.
- **Restore button (`#citizen-preview`)**: a chat-bubble icon button in
  the compact pill (between the input and the teal send; `.citizen-preview`,
  same 2.3rem ghost circle as `.citizen-more`). `syncPreviewBtn()` shows
  it exactly when a reply exists, the card is hidden, mode is compact,
  not edge-hidden, and no turn is running — so hiding the preview is
  never a dead end. Clicking clears `bubbleDismissed` and calls
  `updateBubble()`. It hides again as soon as the card is back, the
  cluster is edge-hidden or full, or a turn starts; the next settled
  reply also resets `bubbleDismissed` (the new card shows on its own).
- **Hint restyled**: `.citizen-hint` (the one-time "Drag me, tap me.")
  swapped its white pill for the same dark glass (`rgba(11,18,34,0.9)`,
  strong border, blur) so no white box remains in compact state.
  The first-run hint timer is created once and cleared in the cleanup.

## L1 fork — compact preview stays anchored (2026-12-29)

Bug fix: hiding the reply preview or restoring it via `#citizen-preview`
pushed the avatar and the compact pill up/down. Cause: the preview card
was an in-flow flex child above the pill; a dragged cluster is
top-anchored (`left/top` inline, `bottom: auto`), so adding/removing the
card changed the cluster's height and moved everything below it.
Fix (CSS only, in `citizen.html`'s `<style>` block; no store.ts change):

- `.citizen-compact` is the card's containing block (`position: relative`).
- `.citizen-cluster .citizen-bubble` is OUT OF FLOW: `position: absolute;
  left: 0; right: 0; bottom: calc(100% + 8px); width: auto; z-index: 2`.
  It floats just above the pill at the compact column's full width.
- The compact column's layout height is now always just the pill; the
  cluster's height is max(pill, avatar) — unchanged by card visibility,
  content height, or the hide/restore toggle. Toggling the preview no
  longer moves the avatar or pill.
- Consequence: `keepOnScreen()` in `updateBubble` no longer sees the
  card's height (cluster rect excludes the absolute child), so a cluster
  dragged very close to the top edge can have the card extend above the
  viewport; the avatar/pill stay put by design.

## L1 fork — compact mode uses the panel's dynamic geometry (2026-12-29b)

Bug fix: while dragging the avatar, the expanded panel tracked the avatar
smoothly (continuous blended geometry), but the compact column only
updated once the pointer was released.

- `module.yaml` points `store` at the new `store-citizen.ts` wrapper
  around `store.ts` (base store untouched). The wrapper attaches after
  `setupCitizen` and gives `.citizen-compact` the SAME avatar-anchored
  blended geometry as the open panel: vertical blend `f` across `BAND_Y`
  (bottom-aligned → top-aligned in the upper half), horizontal blend `h`
  across `BAND_X` (dock-left → dock-right), width fitted to the larger
  side availability (`fitDim`, min 200), updated on every pointermove
  during an avatar/grip drag (window bubble phase — after the base store
  has moved the cluster), and snapped with the same short 180ms
  transition on drop / resize / mode change. The live dock class flips
  during compact drags too (avatar mirror).
- `citizen.html` inline style: `.citizen-compact` is now
  `position: absolute` (out of the cluster flex flow, like
  `.citizen-panel`), so the cluster box is just the avatar in compact
  mode as well; the reply preview stays absolute inside it. `store.ts`'s
  base drag handler still moves the cluster and sets `p.dock` on drop,
  but its compact-only-on-drop dock update is superseded by the wrapper's
  live layout.
- **Smooth vertical blend (2026-12-29c):** the compact reply bubble's
  vertical side is blended continuously too, not toggled by a class at
  the midline. `store-citizen.ts` sets the bubble's `top` inline as
  `lerp(-8 - bubbleHeight, pillHeight + 8, f)`: above the pill in the
  lower half, below it in the upper half, sliding smoothly through the
  same `f` band the panel uses (the pill itself stays avatar-anchored).
  A `ResizeObserver` + class `MutationObserver` on `#citizen-bubble`
  re-position it when the preview appears, dismisses, or resizes. The
  drop transition includes the bubble's `top` (180ms). No `flip-y`
  class is toggled on the compact column.

- **Constellation OS Item 5 (0.112.0):** the Agent is a first-class
  application (`app: true`, `launcher: true`, route `#/m/_core/agent`)
  and keeps the draggable citizen overlay. Both mounts share one
  conversation through `ca2-agent-session` and the `_core.agent.session`
  / `_core.agent.settled` events; citizen position/mode persists
  independently in `ca2-agent-presence`. Quick-presence expand opens the
  full app at the live session (`?s=<id>`), and the citizen head plus the
  Menu Bar command `_core/topbar:open-agent-beside` open the Agent in the
  shell-owned beside pane via `host.shell.openApp('_core/agent', { mode:
  'beside' })` (no neighbor DOM/state coupling). When mounted as a Space
  app surface the Agent uses `host.surface.spaceId`; otherwise
  `host.shell.activeSpace()` then `ca2-space` — the Agent never claims
  active-Space state and Space instructions remain on the engine path
  exactly once. A context strip reads declared providers from
  `host.shell.listContexts()` (provenance + permitted actions only; no
  neighbor private data) and re-renders on `onContexts`. `store.ts`
  subscribes to `agent.open-beside`.

## L1 fork — edge-hide refinements (2026-12-29d)

The drag-off-the-screen-edge mechanism was improved end to end, and the
citizen behaviour was split into `citizen.ts` (presence load/save, the
command palette attach, `setupCitizen`); `store.ts` keeps `ChatSurface`
and imports `setupCitizen`, `attachCommandPalette`. All edge styling for
this pass lives in `citizen.html`'s inline `<style>` block (after
`style.css` in the cascade):

- **Exact sliver + resize re-flush.** Edge-hide now places the cluster
  FLUSH against its screen edge (`flushToEdge()` in `apply()`): the CSS
  transform's 34px sliver is exactly 34px — the in-drag 8px `EDGE` clamp
  no longer stacks on top of it. On viewport resize (`apply()` via
  `onWinResize`) a hidden cluster re-flushes to the new edge instead of
  stranding off-screen.
- **All four edges + flick.** `edgeAtPoint(x, y, EDGE_SNAP)` picks the
  nearest edge within `EDGE_SNAP = 16px` (corners go to the closest;
  `edge-bottom` is now reachable). On drop a quick outward flick
  (`>= 0.7 px/ms` within the last 100ms, pointer within `FLICK_DIST =
  48px` of that edge) also arms edge-hide. Still compact mode only.
- **Restore ≠ open chat.** Pressing a hidden sliver restores the avatar
  on pointerdown, and the click that follows is swallowed (`suppressClick`
  for one tick): a press restores, a second tap toggles compact/full.
  Keyboard Enter/Space on the focused hidden avatar still restores via
  the click handler's hidden-edge branch.
- **Live drag intent.** While a compact drag brings the pointer into the
  snap zone, `setEdgeIntent()` adds `edge-intent` + `edge-intent-<side>`
  to the cluster: a thin accent strip on that screen edge (`::after`,
  `position: fixed`) and a drop-shadow glow on the avatar. Cleared on
  drop, pointercancel (`pointercancel` now ends the drag cleanly) and in
  `apply()`.
- **Peek.** `pointerenter`/`pointerleave` peeking is unchanged, but the
  peek transform is directional now: the avatar slides 8px in from its
  own edge (`edge-left.is-peeking` → `translate(8px, 0)`, etc.).
  `focus`/`blur` on the avatar also peeks while hidden, so Tab reaches
  a keyboard path to the avatar. The base `.citizen-cluster { transition:
  transform 220ms ease }` (inline) lets a restore glide in; reduced
  motion disables it.
- **Deterministic edge rotation.** Edge rotations in the inline style
  are repeated with the `.dock-right` combination so the edge orientation
  always beats the dock mirror regardless of specificity/order.
- **Compact wrapper sync.** `store-citizen.ts` observes the cluster's
  class list and re-fits the compact column the moment the cluster
  leaves the edge-hidden state (press-restore, keyboard, resize, load) —
  the wrapper is no longer blind to non-drag restores.

- **OS-fit (0.119.0):** `shell.commands` declares `open`
  (`#/m/_core/agent`), `open-beside` (`agent.open-beside`), `new-session`
  (`agent.new-session`, calling the shared `startNewSession()` used by
  the New session button) and `refresh` (`agent.refresh` resyncs history
  and contexts); `shell.menus` adds the Agent menu and `shell.context`
  declares the `agent` provider (conversation open/new and ready/working,
  actions open/new-session/refresh), published only while Agent is the
  active app and cleared on leaving or unmount. **Citizen follow-ups:**
  `#citizen-head-open` wraps the full-panel header avatar as a real
  button that opens the full routed Agent page; the floating avatar has
  `aria-label`/title "Open chat — drag to move"; both resize grips are
  real `<button type="button">` controls with aria-labels, titles,
  `aria-keyshortcuts`, focus-visible rings, and ArrowUp/Down or
  ArrowLeft/Right resize the panel by 24px per press with the same bounds
  and persisted presence as pointer drag.
- **0.114.0 chat images are keyboard buttons:** `chatImage` renders
  `role="button"`, `tabIndex=0`, `aria-label="Open attached image in a new
  tab"` and handles Enter/Space with `preventDefault` to call the same
  `window.open(src, '_blank')` as click; `.chat-image:focus-visible` uses
  `--os-focus-ring` and its transition is disabled under reduced motion.
- **0.120.0 citizen modal/route suppression + edge handle (2026-12-31):**
  a `MutationObserver` + pointer/keydown timer (setTimeout, not rAF —
  rAF pauses in occluded tabs) adds `is-citizen-suppressed` while any
  modal/dialog/popover/overview is open (Spaces dialogs, Files dialogs,
  About overlay, host confirm, Dock More/Customize/results, topbar
  dropdowns, `<dialog open>`); the full routed Agent app adds
  `is-citizen-agent-route` and hides the citizen, and any `#/m/` route
  collapses a full floating panel on navigation. Edge-hang stays opt-in
  and gets a persistent labelled `#citizen-edge-handle` at the tucked
  edge, larger snap/flick thresholds (`EDGE_SNAP = 24`, `FLICK_DIST = 64`),
  a pulsing 5px edge-intent strip, top tuck anchored to
  `host.shell.chrome().top`, persisted preview dismissal
  (`presence.previewHidden`), pointer-restore guard
  (`restoredFromHiddenByPointer`), and 300ms click suppression after a
  moved drag so only a deliberate second press opens the composer. The
  avatar's focus-visible ring is a 50%-radius outline.

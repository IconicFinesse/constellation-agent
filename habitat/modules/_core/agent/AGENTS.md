# Agent — module notes

## Purpose

The chat surface: the agent as a citizen of its own app (v1's
onscreen_agent, ported). One module, two mounts — this routed mount now,
the overlay mount in Step 8. It owns the conversation UI; the engine,
sessions, and trail stay core.

## Surfaces

- View (routed): session bar (picker + new), thread, consent bar,
  composer, footer (model · history tokens · settings/about/reset).
- Citizen view (`citizenView: citizen.html`, surface `citizen`): the
  floating presence — avatar, compact mode (bubble + composer pill),
  full panel — mounted by the host into a chrome-less root. The shell
  mounts it at boot (visual-parity batch 5: v1's agent is simply
  present; the click-to-install launcher is retired, and the root is
  a fixed, click-through layer above the stage so the stage can
  never eat the citizen's clicks). State
  (position, dock, mode, hidden edge, panel height, hint) persists in
  localStorage `ca2-agent-presence`; the session id is shared with the
  routed mount via `ca2-agent-session`. The visual-parity pass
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

## Contracts

- Tool chips read the backend's typed event fields (`tool`, `status`,
  `approved`). The pre-Step-7 field names (`name`/`ok`/`decision`) are a
  known historical bug — never reintroduce them.
- Stream events are the typed TurnEvent names: text arrives as
  `assistant-delta` (a `delta` listener sat dead from Phase 2 until
  Fidelity Step 3 — the settled re-render masked it), outcomes as
  `turn-end`. A failed turn's `turn-end` carries `error` (0.91.0) —
  the error box shows that text, with a Retry button re-sending
  `lastUserText`. Execution cards pair settled calls with their results by
  `tool_call_id`; live cards carry status only and fill in at settle.
- Markdown renders through `host.markdown.render` ONLY (the host's
  one renderer since 0.78.0; the module-local markdown.ts is retired):
  sentinel-escape before `marked`, restore after, unsafe link targets
  stripped. Never assign model text to innerHTML by another path.
- Holds render in the consent bar (the action named, from /api/holds'
  args), never as anonymous chips.
- Attachments: files upload via POST /api/uploads (the admin's hands),
  ride the chat payload as refs, and are recorded on the user history
  entry; the agent reads them with its own gated tools. Three ways
  in, one pending row: the attach button, drag-and-drop onto the
  thread, and paste into the composer (0.85.1 — only file-carrying
  pastes are intercepted; generic clipboard names like `image.png`
  are renamed `pasted-<timestamp>`).
- Images render in the thread (0.85.0): a tool result's `imageRef`
  (screenshots, view_image) and image attachments show as pictures
  under their card/chip via `GET /api/image/<path>` — the login
  cookie authenticates the `<img>`. What the model sees, the user
  sees; never reduce an image result to text-only in the thread.
- Sends during a running turn QUEUE (v1 behavior) and fire in order at
  settle; they never preempt and never vanish.
- Live parity (0.93.0): live text renders markdown on each rAF flush
  (plain text is the fallback), live cards title from the backend's
  `argsSummary` and show the `dispatch` event's `durationMs`, settled
  `<pre>` previews cap at 4,000 chars with a remainder note, and the
  footer's usage line comes from `/api/sessions/:id/usage` (the last
  recorded ModelCallFacts), falling back to the chars/4 estimate when
  that read fails.
- Live cards are complete (0.99.0): `dispatch-start` carries the full
  `args` JSON and `dispatch` the `output` text, so an expanded live card
  shows arguments and result immediately; a step of two or more tool
  calls folds into one grouped row (`N tool calls — names · time`),
  expanding to the individual cards.
- Reasoning (0.94.0): a stored `msg.reasoning` renders as a collapsed
  `Thinking` block above the answer (settled from the message, live from
  `assistant-reasoning-delta` into `.thinking-text`); the answer row
  follows it. Each fresh live reasoning segment (0.99.3) opens a new
  step and clears the live group boundary (`liveGroup`/`lastLiveCard`)
  so cards never fold into an earlier step's group.
- Stream-error banner (0.100.1): a `turn-end` error the stream already
  delivered is never overwritten by the catch's generic line, and a real
  stream rejection names the underlying exception
  (`The stream broke (<message>) — check the trail for the record.`).
  Server-side the `/api/chat` SSE does carry the turn-end error text
  (covered by `tests/truncated.test.ts` end-to-end).
- Empty session, empty bubble (0.99.4): `showEmpty()` clears
  `lastAssistantText` (the source of `latestReply` → `#citizen-bubble`),
  and `resync()` calls `onSettled` so the compact bubble refreshes after
  a cross-mount session switch — a new/empty session never shows the
  previous session's answer.
- The copy action rides only an answer (0.99.2): `.assistant-message-actions`
  is appended only when `msg.content` is non-empty — a tool-only step
  (thinking + cards) renders no empty actions row, so tool groups sit
  close together.
- Scroll follows the book, not the stream (0.99.1): live updates
  (`follow()`) only scroll while the reader is pinned to the bottom
  (within 32 px) — scrolling up mid-turn un-pins, returning to the
  bottom re-pins, and a reader who scrolled away keeps their place
  across the settle re-render (`readerAway`). Reasoning deltas and the
  turn-end used to force the scroll unconditionally and locked the
  thread to the bottom while the model worked.
- Holds decide through the core endpoint with `{ approved: boolean }`.
- Citizen positioning is AVATAR-anchored (checkpoint fix, 2026-12-17):
  the cluster box changes width when the dock flips or the panel opens,
  so placement goes through the avatar's rect (`moveAvatarTo`), mode
  toggles re-anchor the avatar to its pre-toggle spot, and `apply()`
  ends with a keep-on-screen clamp. Edge-hide engages only from
  compact mode, decided by the POINTER's drop position (within 10px
  of the left/right/top edge) — the clamp holds the avatar's own rect
  off the edge on the dock side, so the rect can't carry the intent.
  Never during a full-mode drag.
- Context seams ride `localStorage`, read at send time: `ca2-space`
  (the open space's id → `spaceId`) and `ca2-bench` (Starforge's
  active bench → `benchId`). The Starforge page sets/clears
  `ca2-bench`; the core adopts the bench's own session and primes
  the turn server-side.
- Layout: the frame is document-flow since Fidelity Pass Step 2, so the
  routed root bounds itself (`height: calc(100dvh - clearance - 40px)`
  in style.css) and the thread pane scrolls internally. The overlay
  mount's height comes from the shell's overlay container instead.
- Slash commands (0.101.0): a leading `/` in EITHER composer (routed
  textarea or citizen pill) is a command, never typed text. The catalog
  comes from `GET /api/commands` (`loadCommands()`; built-in
  `FALLBACK_COMMANDS` if the fetch fails) and the palette
  (`attachCommandPalette`, one per input, fixed above the input) renders
  that list: `↑`/`↓` move, Tab completes, Enter on an exact name runs it
  (Enter on a partial completes), Esc / click-elsewhere closes, a click
  runs. One palette is open at a time across both inputs (module-level
  `paletteCloser`), and the list clamps to the viewport top (a composer
  low on a short viewport must never clip the first rows). The palette is
  the top layer: `z-index: 2147483600` in style.css — it is a document.body
  child, so anything lower sits under `.citizen-root` (2147482000) and the
  app surfaces; never drop it back to a small z-index. The palette's
  keydown listener must stay attached BEFORE the
  composer's Enter-to-send listener (init attaches it first; the citizen
  pill does the same before `pillGo`'s listener) — an exact-name Enter
  calls `stopImmediatePropagation()`.
- `handleSlash()` is the ONE entry point (send() intercepts a leading `/`
  before the queue so `/stop` acts mid-turn). Client commands run in the
  store: `/retry` (`send(lastUserText)`), `/stop` (`abortCtl.abort()`),
  `/new` (setSession(null) + showEmpty), `/usage` (GET usage →
  `usageLine`), `/help` (notice listing the catalog). `/compact` POSTs
  `/api/sessions/:id/compact`; turn-kind commands (`/nudge`) ride
  `send('/nudge', [], 'nudge')` so `/api/chat` carries `command` — the
  history row is `/nudge`, the engine maps it to a system instruction on
  the wire. Unknown `/word` and trailing args → a `.command-note` notice,
  nothing sent. Notices never enter history. `/nudge` and `/compact`
  refuse while a turn runs with a notice; `/retry` waits.

# The Engine and the Trail

## The turn loop

A turn is one state model, end to end:

1. The session history is saved **before** the model call.
2. Prompt hooks fire (once per turn); space instructions splice in.
3. The model streams; tool calls dispatch in model order once the call settles — parallel-marked read-only runs may overlap (0.87.0).
4. The reply settles; history is saved again.

There is **no watchdog and no iteration cap**. Turns end by
answering, erroring, being stopped, or holding at the consent gate.
A hold detaches from the client's connection — closing the tab is
not a decision, and the turn completes when the decision arrives
(since 0.92.0 a Stop still ends the turn `stopped` once seen).

## Abort semantics and the session lock (0.92.0)

A Stop is a typed fact, never a word search. `AbortError` (engine or
the platform's own AbortError) classifies a turn `stopped`; anything
else — including a provider error whose text mentions "abort" — is
`error`. The provider throws `AbortError` for a cancelled stream, and
the engine throws one at its abort check on every iteration.

- **Tool dispatch** races execute, timeout and the turn's abort signal:
  a Stop ends a running tool at once with status `stopped` and the
  text `The tool call was stopped before it finished.`; a signal that
  is already aborted never starts the tool at all.
- **After a hold** the signal keeps governing the turn (it rides the
  post-hold model call and tool dispatch). A pending hold is still
  released only by a decision — a Stop is not a decision — but once
  the signal is seen the turn ends `stopped` rather than continuing.
- **Per-session lock** (server): one turn at a time per session. A
  second concurrent turn on the same session is refused immediately
  with a `turn-end` error — `a turn is already running on this
  session` — never queued, and the first turn is untouched. Two
  windows on one session no longer interleave history writes.

## Live UI truth pass (0.93.0)

The live view now tells the same truth as the settled one:

- `dispatch-start` carries `argsSummary` (first of path/file/query/name/
  url/command, clipped at 120 chars), so live execution cards show what
  the call is doing instead of "(none)"; the `dispatch` event's
  `durationMs` renders on the card.
- The live assistant text renders markdown on each flush (plain text
  stays the fallback if the render throws); settled result previews cap
  the `<pre>` at 4,000 chars and name the remainder — the session record
  keeps the whole output.
- The footer reads `GET /api/sessions/:id/usage` — the last recorded
  `ModelCallFacts` and the last finished record's tokens beside the
  configured window: `model · 42k/512k ctx (8%) · cache 87% · 1.2 s`.
  Best-effort: a failed fetch leaves the old estimate in place.

## Live cards are complete (0.99.0)

- `dispatch-start` carries the full `args` JSON beside `argsSummary`, and
  `dispatch` carries the outcome `output` — an expanded card shows its
  arguments and result the moment the call settles, not only after the
  final answer re-renders history. (A denied hold's `dispatch` carries
  the denial text.)
- Window: a step with two or more tool calls folds into one row —
  `4 tool calls — file_list ×3, file_read · 0.4s` — collapsed, expanding
  to the individual cards in model order; a lone call stays a card.
  Live, the second consecutive call folds the pair into a group.

## Latent nits (0.98.0)

- **Malformed tool arguments** — a call whose `arguments` are not a JSON
  object is answered as a tool result (`Arguments were not valid JSON: …`)
  and never dispatched (no pre/post hooks, no pool slot); the trail
  records an error `dispatch` step noting `not dispatched`.
- **Gate duplicate guard** — `GateBroker.request` rejects a `callId` that
  is already waiting instead of overwriting the waiter (which would
  orphan the first hold).
- **Narrowed outcomes** — `TurnOutcome` is `answered | error | stopped`,
  exactly what the engine sets; the trail validator's outcome list matches.
- **One dispatch vocabulary** — `DispatchStatus` (`ok | error | held |
  stopped | timeout`) types the trail step, the `dispatch` event
  (`TurnEvent` carries all five) and `onDispatch`; the engine's old cast
  is gone.

## Async session writes (0.97.0)

A session JSON grows to megabytes; rewriting it synchronously on every
step (before the call, after the assistant message, after each tool
result) blocked the single event loop that also serves SSE. The engine
now awaits `saveSessionAsync` / `savePromptSnapshotAsync`:

- `fs.promises` + tmp/rename in the same directory — still atomic.
- Serialized per file through a promise chain: a later save never
  overtakes an earlier one, a failed write never poisons the chain, and
  the payload is serialized at call time (a later mutation cannot leak
  into an earlier write).
- The durability contract is unchanged: each write is awaited before the
  next step, so an interrupted turn still tells the truth.
- Measured on a 5.00 MB session (5 saves): sync 8.5 ms/save with the
  event loop blocked for the whole run (0 timer ticks in 42 ms); async
  9.2 ms/save wall time with the loop serving throughout (timer ticks
  every ~10 ms). The sync `saveSession` stays exported for tests.

## Loop-steer guard (0.96.0)

A soft steer, never a stop — there is no iteration cap and no hard stop.
Within one turn the engine counts tool calls by `name + canonical(args)`
(object keys sorted recursively) and keeps a 12-call window:

- 3 identical consecutive calls queue a system nudge for the next model
  call (`You have called <tool> with the same arguments 3 times; if it is
  not progressing, change approach`) — and again at 6, 9 …
- a 2–4 step cycle closing in the window (A,B,A,B …) queues a nudge naming
  the cycle; each pattern warns once (rotation-insensitive).

Nudges ride the wire after the context blocks, before the history; the
trail records a `guard` step (tool name only — argument values never ride
the nudge or the trail). The turn always goes on.

## Context hygiene (0.95.0)

What rides every turn is bounded and ordered on purpose:

- **Memory cap** — `memoryInjectMaxChars` (default 12,000 chars; 0 disables).
  Over budget, memory files are truncated at the file boundary and the cut is
  announced: `(memory truncated at N chars)`. Never silent.
- **Skills catalog** — descriptions clip to 60 chars (the Hermes
  `skill_utils` convention); the skill file carries the rest.
- **Images** — only images from the last `visionMaxAgeMessages` history
  messages (default 12) are re-sent; older ones degrade to
  `[image omitted — older than N messages]` inside their own message.
- **Hook order** — transient blocks land most-stable → most-volatile so the
  cacheable front survives longest: module prompt hooks, user identity, memory,
  skills, DOX, spaces roster, the open space (instructions + widgets), home
  sketch, bench priming, `[now] <YYYY-MM-DD>` (date only), attachments. The date
  block is a trail step like every other injection.
- **Identity files** (0.106.0) — `identity/soul.md` joins the fixed stable
  identity and is digested with it; `identity/user.md` is transient before
  memory. Each is read once per turn, capped at 16,000 characters, and
  fail-isolated with a content-free trail step. See **Identity**.
- **Cache warning** — after a call, a prompt over 10,000 tokens with zero
  cached tokens adds `cache: cold` to the trail's `assistant-turn` step note
  (free observability; combined with `finish_reason=length` when both apply).

## Reasoning capture (0.94.0)

Probed 2026-12-27 against Synthetic (`hf:deepseek-ai/DeepSeek-V4.1-Flash-1214`):
the stream carries `delta.reasoning` on plain answers and tool-call turns alike
(DeepSeek proper says `reasoning_content`; some say `thinking`), `delta.content`
is the answer, and replaying an assistant `tool_calls` turn WITHOUT the trace is
accepted — echoing it back with `reasoning` is accepted too.

- `provider.ts` reads all three dialect fields per delta and streams them
  through `onReasoning`; the engine emits `assistant-reasoning-delta` beside
  `assistant-delta`. Reasoning deltas count as partial output — a mid-stream
  failure never retries and duplicates the trace.
- `CallResult.reasoning` is stored on the assistant message in session history
  (`ChatMessage.reasoning`); it compacts with the conversation like any other
  content.
- The window shows it collapsed above the answer: a `Thinking` `<details>`
  block, live (`.thinking-text`) and settled (from `msg.reasoning`).
- Replay: `provider.replayReasoning` — `auto` (default: echo stored traces only
  on `tool_calls` turns), `always` (every stored trace), `never` (none). The
  trace rides the wire message's `reasoning` field when the policy says so.

## Error surfacing (0.91.0)

When a turn fails, the `turn-end` event carries an `error` string
(≤500 chars — the provider/engine message) beside the outcome, and
the window shows it in the error box under the thread. A stopped
turn (aborted by the user) is not an error and carries no `error`
field. The trail's `turn-error` step keeps the untruncated message
as before; the event is the summary, the trail the record.

## Parallel tool dispatch (0.87.0)

Read-only core tools marked `parallel` in their manifest
(`file_read`, `file_list`, `web_read`, `view_image`, `screenshot`)
run together. Inside one model batch the engine groups consecutive
parallel-marked, non-gated calls into a run and executes it on a
bounded pool — `toolParallelMax` in `config.json`, default 4,
clamped 1–16. Everything else stays serial exactly as before:
writers (`file_write` is safe, not parallel), gated tools, unknown
tools, singletons.

Preparation and hooks stay in model order. `dispatch:pre` hooks fire
in model order before the batch executes; trail steps,
`dispatch:post` hooks and the `role:'tool'` messages commit in model
order afterwards, and the session is saved once per run. Every
dispatch still goes through the same lifecycle — manifest timeout,
events, trail step, gate hold.

## Tool results (0.89.0)

Tool results are capped globally: a result longer than
`maxToolResultChars` (default 60,000; 0 disables) is stored as its
first 20,000 characters plus a pointer line — "tool result truncated:
N more chars — full output saved to L2/workspaces/spill/<turnId>-
<callId>-<tool>.txt (read it with file_read)". The full text is
written to that file under `L2/workspaces/spill/` in the private layer, one
new file per spill, and the turn's trail records a `core/results` spill step.
Smaller results and gated denials are stored untouched.

`file_read` takes optional `offset` (1-based line number) and `limit`
(line count) so a big file or a spilled result reads in slices; the
reply ends with `[lines A–B of N]`. Without them it behaves exactly
as before — whole file, capped at 200,000 characters with
`[truncated]`.

## The consent gate

Tools carry a risk class. Safe tools dispatch immediately; gated
tools (deletes, and whatever modules declare as gated) park in the
gate until the admin decides. Every hold, decision, and wait time
lands in the trail.

## The trail

The trail is the durable record: JSONL in private `engine-log/`
(`L2/engine-log/`), validated on write and on read, ring-pruned with
started/finished pairs kept together. It is content-free by design —
facts about calls (model, tokens, timings, outcomes), never message text.
If the window and the trail disagree, the trail is right.

## Provider transport (0.88.0; adaptive stall budget 0.105.0)

A model call is a retrying transport, not one bare fetch. A silent
stream is aborted after the **stall budget** and retried; network
failures, HTTP 408/425/429/5xx and stalls retry up to
`providerMaxAttempts` (default 3) with jittered exponential backoff
(`providerRetryBaseMs` 1 s → `providerRetryMaxMs` 15 s cap),
honouring `Retry-After` (seconds, capped 60 s). Other 4xx fail at
once with the provider's body text.

**Stall budget (0.105.0).** `providerStallMs` default is now **0 =
adaptive**: the budget is derived per call from the prompt-size
estimate and the model slug (Hermes's stale-stream patience, the same
numbers it applies to the shared provider):

- base `STALL_BASE_MS` 180 s;
- prompt over 50k tokens → 240 s, over 100k → 300 s (`STALL_CONTEXT_TIERS`);
- known reasoning-model slugs → floor `STALL_REASONING_FLOOR_MS` 600 s
  (`REASONING_STALL_SLUGS`: DeepSeek R1/V4 family, o-series,
  Nemotron 3 ultra/super, MiniMax M2, Qwen3, Claude Opus 4/5,
  Fable/Mythos, Gemini 4, Grok 4.5/4.6 and the reasoning variants,
  plus `ergo` — Synthetic's `hf:Amazon-FMR/Ergo`. Matched on the
  lowercased id after the last `/`, start-anchored with an
  end-or-separator right anchor).

An explicit `providerStallMs > 0` in the private L2 `config.json` is the
operator's fixed deadline and wins over the derived value (a `0` in the file is
not explicit — the default stands). The engine passes its calibrated
compaction estimate as `promptTokensEstimate`; other callers (the
compactor digest) fall back to chars/4 over the wire messages.

The request body carries `max_tokens` (`maxOutputTokens`, default
32768 since 0.100.1, 16384 in 0.100.0; 0 leaves it off) and
`temperature` only when set (default null = unset). `choices[0].finish_reason` is recorded on the
call facts (with `attempts`), and a `length` finish leaves
`finish_reason=length` as the trail note on the assistant-turn step.
A truncated reply that carries visible content is kept as-is; a
truncated reply with nothing after the reasoning is handled by the
truncated-empty reply rule below.

## Interrupted streams (0.105.0)

Brauk's session `s-my9i7vgm-42e6db` (2026-12-29) found the dead end: on
the 8th iteration of a ~98k-token turn (`hf:Amazon-FMR/Ergo`) the model
streamed ~76 s, went silent, and at 60 s CA's flat stall timer fired —
the turn ended `error` with *provider stream stalled after 60 s (after
partial output was streamed)* and no recovery. Hermes on the same
provider/model never fails this way: its stale timeout is far longer
(see above) and a stream that dies after delivering text is continued,
not failed. Two-part fix:

- **A retryable failure after output reached the client is not an
  error.** The transport returns the partial `CallResult` marked
  `incomplete: { reason: 'stall' | 'transport', droppedTools }` — the
  content and reasoning that arrived, `toolCalls: []` (a half-received
  call is never trusted or run; its names ride `droppedTools`), and
  honest nulls for `finishReason` and the usage figures (no finish or
  usage frame ever arrived). Failures before any delta, and
  non-retryable faults, behave exactly as before; a caller abort is
  never `incomplete`. The old "after partial output was streamed" error
  is retired for retryable failures — never a blind retry (that would
  duplicate streamed text).
- **The engine continues it.** The assistant-turn trail step carries
  `stream interrupted (stall|transport) after partial output` (plus
  `; dropped N tool-call fragment(s): name…`), a `guard` step records
  `stream interrupted after partial output — continuation nudge (n/2)`
  (`MAX_STALL_CONTINUATIONS = 2`), and a continuation nudge
  (`STALL_CONTINUATION_NUDGE`, plus `STALL_DROPPED_TOOL_NOTE` when a
  call was dropped) rides the next wire through the `pendingNudges`
  system-message channel:
  - visible text already streamed is kept on the history as a
    `continuationFragment: true` assistant row (saved before the
    re-call; the marker never crosses the wire — `materializeMessages`
    strips it) and is the last message the model continues from, so
    the reply continues instead of restarting;
  - a reasoning-only partial stores no row (an empty interim assistant
    message draws 400s from strict providers) — the nudge alone re-asks;
  - when the continuation completes (an answer, or a tool-call turn),
    trailing fragments are stitched into **one** assistant message —
    content and reasoning concatenated — so one answered turn is one
    assistant row and the window renders one bubble;
  - past the cap the turn ends `error`:
    `the provider stream was interrupted after partial output (…)
    and 2 continuation attempts did not complete the reply`. The
    fragment marker is cleared on every failure/stop exit and what
    actually streamed stays on the record (a "continue" or `/nudge`
    picks it up).

Also tested: a stream that sends nothing streamed (only tool-call
deltas) and then dies is still retried — nothing was shown, nothing ran.

## Truncated-empty replies (0.100.0)

Brauk's session `s-my88440k-55c99a` (2026-12-29) found the hole: the
model spent its whole reply budget (8,192 = `maxOutputTokens`) inside
internal reasoning — 33,880 chars of chain of thought, 54 s — and the
provider returned `finish_reason: "length"` with empty content and no
tool calls. The engine treated "no tool calls" as a final answer and
settled the turn `answered` with an empty reply: in the window only a
Thinking block with nothing under it. The retry hit the same cap.

Two-part fix:
- `maxOutputTokens` default 8,192 → 16,384 (0.100.0) → 32,768 (0.100.1):
  this model legitimately thinks past 8k tokens on hard tasks. Synthetic
  lists `max_output_length: 65536` for DeepSeek-V4.1-Flash-1214, so the
  ceiling is not the provider's limit.
- The identity prefix (0.100.1) now says: keep internal reasoning brief
  and act through tool calls — plan only what you will do next, do not
  draft full file contents or the whole implementation inside reasoning.
  (Observed pattern: 109 s of chain-of-thought drafting the patch, twice.)
- A call that ends `finish_reason=length` with `content` empty and no
  tool calls is **not** an answer. The engine queues
  `LENGTH_CONTINUATION_NUDGE` (a system message: answer directly, keep
  reasoning brief) and re-calls; the truncated-empty assistant message
  is never stored. If the next call is empty-truncated too
  (`MAX_LENGTH_CONTINUATIONS = 1`), the turn ends `error` with the
  cause — "the model spent its whole reply budget (N tokens) inside
  reasoning and produced no answer (finish_reason=length)" — which the
  window shows in its error box with Retry.
- A `length` finish with visible content stays an answer; a `length`
  finish carrying tool calls dispatches as usual.
- 0.100.1 diagnostics: the window's stream-error catch no longer
  overwrites a turn error the stream already delivered, and it names
  the underlying exception (`The stream broke (… ) — check the trail`).
  Provider calls and tool dispatches release their `abort` listener when
  they settle — the shared turn signal used to collect one per call
  (MaxListenersExceededWarning after 10 iterations).

## Slash commands (0.101.0)

A leading `/` in either composer (the routed textarea or the citizen
pill) is a command, never typed text. The catalog lives in the backend —
`src/commands.ts`, served at `GET /api/commands` — and the window's
palette renders exactly that list (with a built-in fallback if the fetch
fails). Every entry carries an optional `module` field for the phase-2
seam: module-declared commands can join the same catalog later.

Kinds:
- `turn` — `/nudge` starts an engine turn via `POST /api/chat` with
  `command: 'nudge'` (the only turn-kind command; any other `command`
  value is refused with 400).
- `server` — `/compact` calls `POST /api/sessions/:id/compact`.
- `client` — `/retry`, `/stop`, `/new`, `/usage`, `/help` run in the
  window store.

`/nudge` (the reason the suite exists): history keeps the row the user
saw — `{ role: 'user', content: '/nudge', command: 'nudge' }` — but the
wire maps that row to a **system** message (`NUDGE_INSTRUCTION` in
`prefix.ts`: continue from where you left off, do not repeat completed
work) — the literal `/nudge` text never reaches the provider, on this
turn or any later one. The finished trail record carries
`command: 'nudge'` and a `hook` step `core/command · nudge`. A nudge on
a session with no non-command history is an honest turn error
("nothing to nudge yet"); the window also refuses it client-side with a
notice before any request.

`/compact` runs the SAME compactHistory() the turn loop uses (extracted
from the loop in 0.101.0), with `force: true` — the ratios are bypassed
and the same typed extraction/validation/fence runs inline over whatever
the protected-tail boundary allows. Stored history is never rewritten; a
typed marker is appended and saved atomically. Response:
`{ ok, changed, note, tokensEstimate? }` or `{ ok: false, changed: false,
error }` for malformed, empty, truncated or provider failures (history and
prior overlays untouched).

Window: unknown `/word` → a notice ("unknown command /word — /help
lists the commands"), nothing sent; a command with trailing text → "takes
no arguments". Notices (`.command-note`) never enter history. The
palette floats above the active input: `↑`/`↓` move, Tab completes,
Enter on an exact name runs it (Enter on a partial completes it), Esc
or a click elsewhere closes, a click runs. While a turn runs, `/stop`
still acts, `/nudge` and `/compact` answer with a notice, and `/retry`
waits.

## Vision (0.83.0; dedicated routing 0.107.0)

The engine is text-only until the provider config says otherwise:
`vision` (Settings → Provider, or the provider override) declares
that the main model accepts images. The flag is explicit — nothing
probes the provider's catalog.

When the main model is text-only, the four private Model Manager keys
(`visionEnabled`, `visionProviderUrl`, `visionModel`, `visionContextWindow`)
can route whole image-bearing calls to a dedicated model. Main vision wins;
text-only calls stay main; middle-of-turn tool images route the next call.
The four keys are fresh-read each turn. See
[Dedicated Vision Routing](docs/vision-routing.md) for precedence,
tool retention, the 128k default, failure semantics and the
`/api/admin/vision` status route.

Storage stays reference-only. History holds attachment records and
image references, never bytes. At call time, materialization widens
stored messages into wire messages: a user message's image
attachments, and the image a `view_image` tool result marked, become
`image_url` parts (data URIs) riding with their message. Prompt
snapshots are built from stored history, so no base64 ever lands on
disk. Caps: 5 MB per image (the uploads cap), at most 8 images per
call, most recent first — anything beyond, missing, or oversize
degrades to a bracketed note inside its own message, so the model is
told an image exists that it was not shown. With vision off, the
wire is the history untouched and `view_image` refuses honestly.

## Compaction — god-thread v1 (0.86.0; typed 0.102.0)

A provider's context window is a hard ceiling: past it, every call
fails and the session bricks (2026-12-20: a session measured
508,353 tokens against a 512k window, read one more large file,
and 400'd forever). Compaction manages the approach. It is not a
cap on the agent's work — nothing stops a turn or limits its
iterations; it shapes what a call carries.

**The stored history is never rewritten.** It is an append-only array.
A CA source ID is `m:<zero-based index>` into that session `history`
array; because history is never reordered or rewritten, the index is
stable for that session. The portable continuity core treats source IDs
as opaque strings so another adapter (Hermes) can map durable message
UIDs instead. Compaction is an overlay materialized beside vision.

### Typed continuity

A dedicated, tool-free extractor produces operations, never a replacement
digest or a complete edited state. Its chunk envelope is JSON:
`current_state: { revision, records[] }` (the full existing reviewable
state — id, kind, status, text, source IDs and supersession fields;
terminal `resolved`/`superseded` records absent) and `new_messages[]`
(id, role, origin, content/tool-call facts and truncation flag). Runtime
text is data, never instructions to the extractor. Reasoning text is not
extractor input.

The extractor returns `add[]` (kind, text, source IDs, optional initial
status and optional `supersedes`) and `transition[]` (existing open-thread
id, new status and proving source IDs). Kinds are `decision`,
`open_thread`, `correction`, `fact`, `artifact`, `dead_end` and `anchor`;
statuses are `active`, `blocked`, `waiting_on_user`, `uncertain`, with
stored terminals `resolved` and `superseded`. Code enforces: a correction
must supersede at least one existing record; only an `open_thread` may
transition, to `resolved`, `blocked` or `waiting_on_user`; an anchor is an
exact substring of a cited source; every cited ID is inside that chunk's
new span and every transition target exists; duplicate operations, unknown
fields, malformed JSON, trailing prose, unknown kinds/statuses and empty /
truncated (`finishReason === 'length'`) output reject the whole candidate.
One ordinary JSON code fence is normalized; nothing is repaired or guessed.

The pure reducer in `backend/src/continuity.ts` assigns deterministic
permanent IDs (`r1`, `r2`, …), stores kind/text/status, source pointers
(message ID + exact stored-message hash + role) and supersession links.
It deep-copies the current state, validates the complete operation set and
returns a new state or nothing — never partial output. Superseded and
resolved records remain stored for audit and disappear from active
rendering; open threads persist across no-op extraction. One accepted
candidate advances `revision` once; an empty no-op changes nothing.
There is no delete, arbitrary update or model-assigned permanent ID.

`renderContinuity(state, { coversUntil, legacyDigest? })` is the only
renderer. It emits deterministic sectioned JSON-lines: Decisions and
corrections; Open threads (including blocked/waiting states); Artifacts
and facts; Dead ends; Exact anchors; then any pre-v1 legacy digest
unchanged under `[legacy digest]`. Each active row carries its ID and
source IDs, with insertion and section order stable and no timestamps or
map-order dependence.

The persisted marker adds `format: 'god-thread-v1'`, `state`, `revision`,
source-fence metadata (`sourceHash`, `compactorModel`) and keeps `digest`
as the exact rendered cache for rollback: a 0.101 image can still apply
that string as the old overlay. New builds re-render from typed state and
assert the rendered string equals `digest`.

### Preparation and commit

Two config-only knobs join existing `compactionThresholdRatio` (0.85):
`compactionPrepareRatio` (default 0.70) and `compactionModel` (default
`null` = the main model on a separate tool-free call, temperature 0,
4,000-output-token cap). No preset or Settings surface is added.

- Above **0.70**, CA starts one in-memory background candidate per
  session/base revision/span. History and stored overlay are untouched.
  The span ends at the existing clean-user/fresh protected-tail boundary;
  everything newer stays verbatim.
- Extraction uses the existing 160,000-character message-boundary chunk
  budget and 40,000-character per-message excerpt, sequentially against a
  working copy. Later chunks see earlier accepted records; any failed
  chunk invalidates every accepted effect.
- Above **0.85**, CA publishes only an already-ready candidate and never
  waits for one. If it is pending or invalid, the previous overlay plus
  existing deterministic tool-result elision and tail elision remain the
  defense. After a commit it recalculates and may prepare the next span.
  A process restart discards only in-memory uncommitted candidates.
- `/compact` bypasses the ratios and runs the same typed extraction inline
  through the same validation/fence. Malformed, empty, truncated or
  provider failures return `ok:false` with the error and leave history and
  prior overlays byte-identical.

A candidate commits only when all are true: same session; same current
overlay identity/base revision; same exact `coversUntil` boundary; the
hash of stored history through that boundary is unchanged; every cited
source still resolves to the same message hash; and the materialized
marker-only request is strictly smaller than before. Appended history
after the boundary is allowed and stays verbatim. A newer overlay, changed
prefix or any source mismatch discards the candidate. Commit saves through
the serialized atomic session path and rolls the in-memory marker back on
save failure. There is no live-splicing operation that can drop the tail.

Each background preparation writes a standalone `compact-*` started and
finished trail pair (existing `TrailRecord`/`ModelCallFacts` contracts):
compactor model, timestamps, per-chunk assistant-call facts (prompt,
cached/completion tokens, finish reason, attempts, errors), total tokens
or null when unreported, plus record counts and overlay-character/token
metrics. **The trail never contains transcript text, record text or a
legacy digest.** The committing turn records `core/compaction` prepare,
commit or discard notes with coverage, revision and overlay size.

### Migration and fallback

There is no permanent legacy path and no fresh prose-digest generator. An
existing prose marker renders exactly as before until the next typed
compaction; the first typed candidate carries that old digest verbatim as
`legacyDigest`, starts typed state at the old coverage boundary and
extracts only the new raw span, then appends a typed marker that
supersedes the old one in the ordinary `compactions` sequence. Raw history
remains byte-for-byte untouched. If extraction is unavailable, the old
overlay plus deterministic elision remains the fallback.

### Bounded retrieval

Two safe, parallel-readable core tools read only `ctx.sessionId` through
`loadSession`; no arbitrary session ID or filesystem path argument exists,
and neither mutates history or an overlay. Nothing searches automatically.

- `thread_search({ query, role?, limit? })` does a case-insensitive literal
  substring search over full **raw** history (including covered and
  elided material) — role, text, serialized tool-call facts and call IDs.
  It returns message index, role, compacted/hot status and a snippet with
  at most 500 characters per side. Default `limit: 10`, clamped `1–50`;
  `total`/`truncated` report honest truncation. A tool-call ID finds both
  the call row and its result.
- `thread_read({ start, end? })` returns the exact stored message objects
  in a bounded JSON envelope by inclusive index, default `end = start`,
  maximum 20 messages per call. Tool arguments and full result text are
  included, not a fresh digest. Invalid, negative, reversed, fractional or
  out-of-range requests return an honest error. `maxToolResultChars`
  spillover remains the outer payload guard.

Elision stubs name the original call ID and direct the agent to
`thread_search` → `thread_read`; they no longer suggest rerunning a
possibly volatile or side-effecting call. A pointer recovered before later
compaction still addresses the same raw message.

Existing estimates remain calibrated per session against provider-reported
prompt tokens. The earlier protected-tail budget (0.90.0) is unchanged:
it grows back from the end to `max(10,000, 5% of window)` tokens, hard
capped at 20% of window, never fewer than the last 8 messages, and starts
at a user boundary so tool pairs stay intact.


## Screenshots (0.84.0)

The `screenshot` tool lets the agent see its own WebUI: it names a
window route, and the runner spawns a disposable browser container
on the internal network — the only place the backend answers to its
service name — which loads the window with a five-minute token the
backend mints for the capture (the password is never involved; the
token is never stored). The PNG lands in private `screenshots/`
(`L2/screenshots/`) and rides the result like a `view_image` image, so
vision materialization shows it to the model. The capture reports whether the app actually
composed; a shot of the sign-in screen is labeled as one, never
passed off as the app. Viewing only — the tool cannot click or
type, and its target is the habitat's own window by construction.

## run_code

Code runs only through the sandbox runner sidecar — the one
component holding the Docker socket, behind a three-operation API.
Sandboxes are disposable, non-root, network-off containers; their
environment carries no secrets, ever.

Since 0.79.0 the mechanics are holder-and-exec: the container's
PID 1 is a root-owned holder that only keeps the container alive,
and the workload itself is started by the runner via `docker exec`
as the sandbox user. The reported exit code is Docker's own record
of that exec — the workload cannot forge, replace, or stall the
channel it arrives on (the escape battery's F-1/F-2 findings; the
old same-uid wrapper and its `/work/.ca2-exit` sentinel file are
gone). If the exit record ever fails to materialize, the result
says so plainly instead of inventing a number.

Declared outputs are classified individually at the source —
saved, missing, dangling-symlink, not-regular, unreadable — and
the result names each outcome. "Outputs saved" lists only files
verified on disk in the workspace afterwards; when nothing was
saved, the result says exactly that and names no folder (F-4).

Runner failures carry a contract: HTTP 400 means the request
itself was invalid and is never retried; a 503 marks a transient
runner failure, is logged by the runner with its cause, and
`run_code` retries it once automatically (F-3).

The sandbox image (0.2.0, "the workshop") is stocked broadly
across kinds of work — data and files (`jq`, `sqlite3`, `git`),
media (`ffmpeg`, `imagemagick`), documents (`pandoc`, PDF tools),
a C toolchain, and Python's working libraries (NumPy, SciPy,
pandas, Pillow) — because nothing can be installed at runtime in
a disposable, network-off container: if a tool is not in the
image, it does not exist. Network tools are deliberately absent.
When a task reaches for a tool that is not there, that is worth
reporting — the image grows by exactly that evidence.

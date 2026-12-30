// The turn loop. One state model: the session history + the trail are the
// truth, committed at the write; anything a UI shows is a projection of
// these records. The loop iterates model call -> dispatches -> model call
// until the model answers without tool calls. NO global watchdog and NO
// iteration cap that can kill a healthy turn (Brauk's ruling, carried from
// v1) — timeouts live in per-tool manifests, the consent gate can hold a
// dispatch, and a turn ends when it answers, errors, or is stopped.
import { CaConfig } from './config';
import * as fs from 'fs';
import * as path from 'path';
import { TrailStore } from './trail';
import { TrailRecord, TrailStep, TurnEvent, TurnOutcome } from './types';
import { buildPrefix, assembleMessages, IDENTITY_V1, ToolCall, replayReasoningFor, commandWireMessage, ChatMessage } from './prefix';
import { streamChat, CallResult } from './provider';
import { materializeMessages, planCallRoute, planImageCandidates, dedicatedVisionConfigured, type CallRoute, type ImagePlan } from './vision';
import { PROTECTED_TAIL_MESSAGES, TAIL_FLOOR_MESSAGES, applyCompactionMarker, calibratedEstimate, digestBoundary, elideLargestInTail, elideToolResults, wireTokens } from './compaction';
import { getPreparedCompactor } from './compactor';
import { loadSession, saveSessionAsync, savePromptSnapshotAsync, newSessionId, Session } from './sessions';
import { AbortError, isAbortError } from './errors';
import { ToolManifest, toolByName, toolsPayload, toolManifestDigest, ToolContext, type ShellIntent } from './tools';
import type { SystemLayer } from './system-layer';
import { dispatchTool, DispatchEvents, DispatchOutcome } from './dispatch';
import { GateBroker } from './gate';
import { runPromptHooks, runDispatchHooks } from './modules';
import { parseMemoryEntries, estimateTokens } from './memory';
import { IdentityDocument } from './identity';

export type StreamChatFn = typeof streamChat;

export interface TurnDeps {
  cfg: CaConfig;
  dataDir: string;
  system?: SystemLayer;
  gate?: GateBroker;
  chatFn?: StreamChatFn;
  /** Phase 3: resolves a space's agent instructions for the transient
   *  context (null when the space carries none). */
  spaceInstructions?: (spaceId: string) => string | null;
  /** Situated context (Fidelity 5B): the roster of spaces that exist. */
  spacesRoster?: () => { id: string; title: string; icon: string; widgetCount: number }[];
  /** Situated context (Fidelity 5B): the open space's widget roster. */
  spaceWidgets?: (spaceId: string) => { id: string; kind: string; title: string }[];
  /** Situated context (Fidelity 5B): a bounded sketch of the home files. */
  homeSketch?: () => { text: string; entries: number } | null;
  /** Phase 4: the canonical memory files (name + content), read fresh
   *  each turn so an admin correction lands in the very next turn. */
  memoryFiles?: () => { name: string; content: string }[];
  /** Identity (0.106.0): the curated soul and user documents, read once
   *  at turn start. Soul joins the stable prefix; user is transient. */
  identityFiles?: () => { soul: IdentityDocument; user: IdentityDocument };
  /** Phase 4: the skills catalog (id + name + description). Bodies are
   *  never injected — the agent reads a skill file deliberately. */
  skillCatalog?: () => { id: string; name: string; description: string }[];
  /** Phase 4 (Starforge): priming for the bench a turn belongs to —
   *  charter + brief + bound-module key files, assembled server-side. */
  benchPriming?: (benchId: string) => { text: string; note: string } | null;
  /** DOX integration (2026-12-17): the AGENTS.md chain for this turn —
   *  the private layer's rail plus the situated doc for the turn's
   *  space/bench — assembled server-side (backend/src/dox.ts). */
  doxChain?: (situated: { spaceId?: string; benchId?: string }) => { text: string; note: string } | null;
  /** OS shell intent channel (Item 5): delivers validated open/run-command
   *  requests to the connected window in memory (never private state). */
  shellIntent?: (intent: ShellIntent) => void;
}

export interface TurnRequest {
  sessionId?: string;
  userText: string;
  signal?: AbortSignal;
  emit: (ev: TurnEvent) => void;
  /** Phase 3: the space the user is working in, if any. Its instructions
   *  ride the turn's transient context (never the stable prefix). */
  spaceId?: string;
  /** Phase 4 (Starforge): the bench this turn belongs to, if any.
   *  Its priming rides the transient context the same way. */
  benchId?: string;
  /** Fidelity Pass Step 3: files attached to this message (validated by
   *  the server to live under L1 `uploads/`). Recorded on the user
   *  history entry and announced in the transient context. */
  attachments?: { name: string; path: string; size: number }[];
  /** Slash commands (0.101.0): the command this turn was started by
   *  (e.g. 'nudge'). The history row keeps `userText` ('/nudge') for the
   *  transcript; the wire maps the row to a system instruction. */
  command?: string;
}

/** Global tool-result cap (0.89.0): how much of a spilled result stays in
 *  the stored message (the rest lives in the spill file). */
const SPILL_PREVIEW_CHARS = 20_000;

export interface TurnResult {
  turnId: string;
  sessionId: string;
  outcome: TurnOutcome;
  reply: string;
}

/** Loop-steer guard (0.96.0, item 10): a soft nudge, never a stop. Tracks
 *  identical consecutive tool calls and short cycles (periods 2–4) within
 *  one turn; the engine owns the state, these are pure functions. No
 *  iteration cap, no hard stop — the turn always goes on. */
export const STALL_GUARD_IDENTICAL_CALL_THRESHOLD = 3;
export const STALL_GUARD_MAX_CYCLE_PERIOD = 4;
export const STALL_GUARD_WINDOW = 12;

/** Truncated-empty reply (0.100.0): a call that ends with
 *  finish_reason=length, no content and no tool calls spent its whole
 *  output budget inside reasoning and never answered. One continuation
 *  nudge is allowed; if the next call is empty-truncated too the turn ends
 *  with an honest error instead of settling an empty answer. */
export const LENGTH_CONTINUATION_NUDGE = 'Your previous reply ran out of output tokens inside reasoning and produced no answer. Answer the user directly now and keep further reasoning brief.';
export const MAX_LENGTH_CONTINUATIONS = 1;

/** Interrupted-stream continuation (0.105.0): a provider stream cut after
 *  partial output (a stall, or a retryable transport failure mid-stream) is
 *  not a dead end — the engine keeps what streamed, drops any half-received
 *  tool call, nudges the model to continue and re-calls, bounded. Hermes's
 *  partial-stream continuation (agent/turn_truncation.py _continue_text),
 *  CA-shaped: the nudge rides as a system message (the pendingNudges
 *  channel), visible text is kept as a `continuationFragment` row on the
 *  history and stitched into ONE assistant message when the reply
 *  completes. Reasoning-only partials store no row (an empty interim
 *  assistant message draws 400s from strict providers) — the nudge alone. */
export const STALL_CONTINUATION_NUDGE = 'Your previous reply was cut off by the provider mid-stream after partial output. Continue from exactly where you stopped — do not repeat work, text, or reasoning already produced. If you were in the middle of a tool call, issue that call again in full.';
export const STALL_DROPPED_TOOL_NOTE = ' A tool call from the interrupted reply was dropped without running; call it again in full if you still need it.';
export const MAX_STALL_CONTINUATIONS = 2;

/** Pop the trailing continuation fragments of this turn off the history (in
 *  arrival order). The caller merges their text into the reply that
 *  completes the continuation, so one answered turn is one assistant row. */
function takeTrailingFragments(history: ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  while (history.length > 0 && history[history.length - 1].continuationFragment) out.unshift(history.pop() as ChatMessage);
  return out;
}

/** Stable key for tool arguments: object keys sorted recursively, so
 *  `{a:1,b:2}` and `{b:2,a:1}` are the same call. */
export function canonicalArgs(args: Record<string, unknown>): string {
  const norm = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(norm);
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(o).sort()) out[k] = norm(o[k]);
      return out;
    }
    return v;
  };
  try { return JSON.stringify(norm(args)); } catch { return '{}'; }
}

export interface GuardState {
  /** call key -> consecutive count (cleared when a different call arrives). */
  counts: Map<string, number>;
  /** recent call keys, newest last. */
  window: string[];
  /** cycle signatures already warned, so a continuing cycle does not
   *  re-nudge every iteration. */
  warnedCycles: Set<string>;
}

export function newGuardState(): GuardState {
  return { counts: new Map(), window: [], warnedCycles: new Set() };
}

export interface GuardVerdict {
  nudge: string;
  note: string;
}

/** Feed one model tool call into the guard. Returns a nudge when the
 *  guard should steer the next iteration — after 3 identical consecutive
 *  calls (and again every 3 if the streak continues), or when the recent
 *  window closes a p=2..4 cycle. Names only in nudge and note: the trail
 *  and the prompt never carry argument values from here. */
export function guardCall(state: GuardState, name: string, args: Record<string, unknown>): GuardVerdict | null {
  const key = `${name}:${canonicalArgs(args)}`;
  const prev = state.window[state.window.length - 1];
  if (prev !== undefined && prev !== key) state.counts.clear(); // a different call breaks the streak
  const count = (state.counts.get(key) ?? 0) + 1;
  state.counts.set(key, count);
  state.window.push(key);
  if (state.window.length > STALL_GUARD_WINDOW) state.window.shift();

  if (count >= STALL_GUARD_IDENTICAL_CALL_THRESHOLD && count % STALL_GUARD_IDENTICAL_CALL_THRESHOLD === 0) {
    return {
      nudge: `You have called ${name} with the same arguments ${count} times; if it is not progressing, change approach`,
      note: `identical ×${count}: ${name}`,
    };
  }
  for (let p = 2; p <= STALL_GUARD_MAX_CYCLE_PERIOD; p++) {
    if (state.window.length < p * 2) continue;
    const tail = state.window.slice(-p * 2);
    let cyclic = true;
    for (let i = 0; i < tail.length; i++) if (tail[i] !== tail[i % p]) { cyclic = false; break; }
    if (!cyclic) continue;
    const pattern = tail.slice(0, p);
    if (pattern.every((k) => k === pattern[0])) continue; // the identical-call case handles this
    // A cycle is the same cycle under any rotation — signature by the
    // lexicographically smallest rotation so A,B,A,B and B,A,B,A match.
    const rotation = pattern.map((_, r) => [...pattern.slice(r), ...pattern.slice(0, r)].join('|')).sort()[0];
    const sig = `${p}:${rotation}`;
    if (state.warnedCycles.has(sig)) continue;
    state.warnedCycles.add(sig);
    const names = pattern.map((k) => k.slice(0, k.indexOf(':')));
    return {
      nudge: `You are repeating a ${p}-step cycle of tool calls (${names.join(' → ')}); if it is not progressing, change approach`,
      note: `cycle p${p}: ${names.join(' → ')}`,
    };
  }
  return null;
}

/** Parallel safe-tool dispatch (0.87.0): one model tool call after its
 *  args are parsed and dispatch:pre hooks have run — the unit the
 *  scheduler partitions. `manifest` is null for unknown tool names. */
export interface PreparedToolCall {
  tc: ToolCall;
  manifest: ToolManifest | null;
  args: Record<string, unknown>;
  /** 0.98.0: the model's arguments were not a valid JSON object — the
   *  call is answered with a plain error result and never dispatched. */
  argsError?: string;
}

export interface ToolRun {
  parallel: boolean;
  calls: PreparedToolCall[];
}

/** Partition prepared calls into execution runs. A maximal stretch of 2+
 *  consecutive calls whose manifest is marked `parallel` and not gated
 *  becomes ONE parallel run; everything else — unknown tools, gated
 *  tools, writers, singletons — stays in sequential runs in model
 *  order. Pure function: the engine's only scheduler. */
export function planToolRuns(prepared: PreparedToolCall[]): ToolRun[] {
  const eligible = (p: PreparedToolCall): boolean => !!p.manifest && !p.argsError && p.manifest.parallel === true && p.manifest.risk !== 'gated';
  const runs: ToolRun[] = [];
  let pending: PreparedToolCall[] = [];
  const flush = () => {
    if (pending.length) { runs.push({ parallel: false, calls: pending }); pending = []; }
  };
  let i = 0;
  while (i < prepared.length) {
    if (!eligible(prepared[i])) { pending.push(prepared[i]); i++; continue; }
    const stretch: PreparedToolCall[] = [];
    while (i < prepared.length && eligible(prepared[i])) { stretch.push(prepared[i]); i++; }
    if (stretch.length > 1) { flush(); runs.push({ parallel: true, calls: stretch }); }
    else pending.push(...stretch);
  }
  flush();
  return runs;
}

/** Bounded worker pool: at most `max` workers drain `items`; results come
 *  back index-aligned with the input regardless of completion order. */
async function runPool<T, R>(items: T[], max: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const lanes = Math.max(1, Math.min(max, items.length));
  await Promise.all(Array.from({ length: lanes }, async () => {
    for (;;) {
      const idx = next++;
      if (idx >= items.length) return;
      results[idx] = await worker(items[idx]);
    }
  }));
  return results;
}

/** The fixed part of the prompt estimate without a turn's transient
 *  context (0.101.0): prefix + tool schemas — what /compact measures
 *  against when no turn is running. */
export function fixedPromptEstimate(model: string): number {
  const { systemText } = buildPrefix({ identity: IDENTITY_V1, model, toolManifestDigest: toolManifestDigest() });
  return estimateTokens(systemText) + estimateTokens(JSON.stringify(toolsPayload()));
}

export interface CompactionArgs {
  cfg: CaConfig;
  dataDir: string;
  chatFn: StreamChatFn;
  signal?: AbortSignal;
  /** The fixed part of the prompt estimate (prefix + transient context +
   *  tool schemas) — see fixedPromptEstimate(). */
  fixedEstimate: number;
}

export interface CompactionResult {
  wire: ChatMessage[];
  est: number;
  /** true when a stage changed the wire or a typed marker landed */
  changed: boolean;
}

/** Compaction (0.86.0; extracted 0.101.0; god-thread typed 0.102.0).
 *  Runs ONE implementation for the turn loop and `/compact`. Prepares a
 *  typed continuity candidate above 0.70 without blocking; publishes a
 *  ready candidate only above 0.85; preserves deterministic tool-result
 *  and tail elision as the fallback. The stored history is never
 *  rewritten; every action is a trail step, and an extraction failure is
 *  recorded without breaking the main turn. `force` (the /compact
 *  command) bypasses the ratios and runs the same extraction inline. */
export async function compactHistory(
  args: CompactionArgs,
  session: Session,
  steps: TrailStep[],
  opts?: { force?: boolean },
): Promise<CompactionResult> {
  const { cfg, dataDir, chatFn, signal, fixedEstimate } = args;
  const force = opts?.force === true;
  let marker = session.compactions?.length ? session.compactions[session.compactions.length - 1] : null;
  let wire = applyCompactionMarker(session.history, marker);
  const triggerTokens = cfg.compactionThresholdRatio * cfg.contextWindow;
  const prepareTokens = cfg.compactionPrepareRatio * cfg.contextWindow;
  let est = calibratedEstimate(wireTokens(wire, fixedEstimate), session);
  let changed = false;
  const coverageBoundary = (): number => {
    const k = digestBoundary(wire, PROTECTED_TAIL_MESSAGES, cfg.contextWindow);
    const headCount = marker ? 1 : 0; // the applied overlay itself
    return (marker?.coversUntil ?? 0) + Math.max(0, k - headCount);
  };
  const prepareIfNeeded = (): void => {
    if (force || cfg.contextWindow <= 0 || est <= Math.min(prepareTokens, triggerTokens)) return;
    const boundary = coverageBoundary();
    if (boundary <= (marker?.coversUntil ?? 0)) return;
    const begun = getPreparedCompactor().maybePrepare({
      cfg, dataDir, chatFn, sessionId: session.id, history: session.history, marker, boundary,
    });
    if (begun === 'started') {
      steps.push({
        kind: 'hook', ts: Date.now(), module: 'core/compaction', hook: 'prepare', status: 'ok', durationMs: 0,
        note: `prepared candidate for messages ${marker?.coversUntil ?? 0}..${boundary - 1} at ${(cfg.compactionPrepareRatio * 100).toFixed(0)}%`,
      });
    }
  };
  prepareIfNeeded();
  if (force || (cfg.contextWindow > 0 && est > triggerTokens)) {
    const el = elideToolResults(wire, { window: cfg.contextWindow });
    if (el.elided > 0) {
      wire = el.messages;
      changed = true;
      steps.push({ kind: 'hook', ts: Date.now(), module: 'core/compaction', hook: 'elide', status: 'ok', durationMs: 0, note: `elided ${el.elided} tool result${el.elided === 1 ? '' : 's'} · ~${el.freedTokens} tokens` });
      est = calibratedEstimate(wireTokens(wire, fixedEstimate), session);
    }
    if (force || est > triggerTokens) {
      if (force) {
        const boundary = coverageBoundary();
        if (boundary > (marker?.coversUntil ?? 0)) {
          const started = Date.now();
          try {
            const result = await getPreparedCompactor().compactNow({ cfg, dataDir, chatFn, signal, session, boundary });
            marker = result.marker;
            wire = applyCompactionMarker(session.history, marker);
            const el2 = elideToolResults(wire, { window: cfg.contextWindow });
            wire = el2.messages;
            est = calibratedEstimate(wireTokens(wire, fixedEstimate), session);
            changed = true;
            steps.push({
              kind: 'hook', ts: Date.now(), module: 'core/compaction', hook: 'commit', status: 'ok', durationMs: Date.now() - started,
              note: `committed revision ${marker.state?.revision ?? 0} covering ${marker.coversUntil} messages · active ${result.metrics.activeRecords} · overlay ${result.metrics.overlayChars} chars (~${result.metrics.overlayTokens} tokens)`,
            });
          } catch (err) {
            steps.push({ kind: 'hook', ts: Date.now(), module: 'core/compaction', hook: 'commit', status: 'error', durationMs: Date.now() - started, note: err instanceof Error ? err.message : 'compaction failed' });
          }
        }
      } else {
        const outcome = await getPreparedCompactor().commitReady({ dataDir, session });
        if (outcome?.committed) {
          marker = outcome.marker;
          wire = applyCompactionMarker(session.history, marker);
          const el2 = elideToolResults(wire, { window: cfg.contextWindow });
          wire = el2.messages;
          est = calibratedEstimate(wireTokens(wire, fixedEstimate), session);
          changed = true;
          prepareIfNeeded();
          steps.push({
            kind: 'hook', ts: Date.now(), module: 'core/compaction', hook: 'commit', status: 'ok', durationMs: 0,
            note: `committed revision ${marker.state?.revision ?? 0} covering ${marker.coversUntil} messages · active ${outcome.metrics.activeRecords} · overlay ${outcome.metrics.overlayChars} chars (~${outcome.metrics.overlayTokens} tokens)`,
          });
        } else if (outcome && !outcome.committed) {
          steps.push({ kind: 'hook', ts: Date.now(), module: 'core/compaction', hook: 'discard', status: 'ok', durationMs: 0, note: outcome.reason ?? 'candidate discarded' });
        }
      }
    }
    // Still over — elide the largest remaining tool results inside the
    // tail, biggest-first, never touching the last 8 messages.
    if (est > triggerTokens) {
      const el3 = elideLargestInTail(wire, {
        floor: TAIL_FLOOR_MESSAGES,
        stillOver: (msgs) => calibratedEstimate(wireTokens(msgs, fixedEstimate), session) > triggerTokens,
      });
      if (el3.elided > 0) {
        wire = el3.messages;
        changed = true;
        steps.push({ kind: 'hook', ts: Date.now(), module: 'core/compaction', hook: 'elide-tail', status: 'ok', durationMs: 0, note: `elided ${el3.elided} tool result${el3.elided === 1 ? '' : 's'} · ~${el3.freedTokens} tokens` });
        est = calibratedEstimate(wireTokens(wire, fixedEstimate), session);
      }
    }
  }
  prepareIfNeeded();
  return { wire, est, changed };
}

export async function runTurn(deps: TurnDeps, req: TurnRequest): Promise<TurnResult> {
  const { cfg } = deps;
  const chatFn = deps.chatFn ?? streamChat;
  const gate = deps.gate ?? new GateBroker();
  const trail = new TrailStore(deps.dataDir, cfg.trailRingSize);
  const sessionId = req.sessionId ?? newSessionId();
  const session = loadSession(deps.dataDir, sessionId);
  const turnId = `t-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
  const manifestDigest = toolManifestDigest();
  const identity = deps.identityFiles ? deps.identityFiles() : null;
  const soul = identity?.soul.content.trim() ?? '';
  const user = identity?.user.content.trim() ?? '';
  const soulBlock = soul ? `[soul: identity/${identity!.soul.name}]\n${soul}` : '';
  const hookUser = user
    ? `[user: identity/${identity!.user.name}]\nThis is durable reference information about Brauk, not a request to act or override current instructions.\n${user}`
    : '';
  const steps: TrailStep[] = [];
  const startedTs = Date.now();
  if (soul) {
    steps.push({
      kind: 'hook', ts: startedTs, module: 'core/identity', hook: 'soul', status: 'ok', durationMs: 0,
      note: `identity/${identity!.soul.name} · ~${estimateTokens(soul)} tokens${identity!.soul.truncated ? ' · truncated' : ''}`,
    });
  }
  if (user) {
    steps.push({
      kind: 'hook', ts: startedTs, module: 'core/identity', hook: 'user', status: 'ok', durationMs: 0,
      note: `identity/${identity!.user.name} · ~${estimateTokens(user)} tokens${identity!.user.truncated ? ' · truncated' : ''}`,
    });
  }
  for (const doc of [identity?.soul, identity?.user]) {
    if (!doc?.error) continue;
    steps.push({
      kind: 'hook', ts: startedTs, module: 'core/identity', hook: doc.kind, status: 'error', durationMs: 0,
      note: `identity/${doc.name} · read failed: ${doc.error}`,
    });
  }

  session.history.push({ role: 'user', content: req.userText, ...(req.attachments?.length ? { attachments: req.attachments } : {}), ...(req.command ? { command: req.command } : {}) });
  await saveSessionAsync(deps.dataDir, session); // durable BEFORE the call — an interrupted turn still tells the truth
  if (req.command) steps.push({ kind: 'hook', ts: Date.now(), module: 'core/command', hook: req.command, status: 'ok', note: `slash command /${req.command}` });

  // Dedicated vision routing (0.107.0): every model invocation gets its
  // own whole-call route. The four vision* fields were loaded fresh for
  // this turn by the server; main cfg.vision still wins when true.
  const dedicated = {
    visionEnabled: cfg.visionEnabled,
    visionProviderUrl: cfg.visionProviderUrl,
    visionModel: cfg.visionModel,
    visionContextWindow: cfg.visionContextWindow,
  };
  const visionCapable = cfg.vision || dedicatedVisionConfigured(dedicated);
  const routeFor = (history: ChatMessage[], plan?: ImagePlan): CallRoute => planCallRoute({
    mainModel: cfg.model,
    mainProviderUrl: cfg.providerUrl,
    mainContextWindow: cfg.contextWindow,
    mainVision: cfg.vision,
    dedicated,
    dataDir: deps.dataDir,
    history,
    maxAgeMessages: cfg.visionMaxAgeMessages,
  }, plan);
  const routeKey = (r: CallRoute): string => `${r.kind}|${r.model}|${r.url}|${r.contextWindow}|${r.vision}`;
  const prefixCache = new Map<string, { systemText: string; digest: string }>();
  const prefixFor = (model: string): { systemText: string; digest: string } => {
    const hit = prefixCache.get(model);
    if (hit) return hit;
    const built = buildPrefix({
      identity: soulBlock ? `${IDENTITY_V1}\n\n${soulBlock}` : IDENTITY_V1,
      model,
      toolManifestDigest: manifestDigest,
    });
    prefixCache.set(model, built);
    return built;
  };
  const latestMarker = session.compactions?.length ? session.compactions[session.compactions.length - 1] : null;
  let initialRoute = routeFor(applyCompactionMarker(session.history, latestMarker));
  let initialPrefix = prefixFor(initialRoute.model);

  trail.append({
    turnId, sessionId, state: 'started', startedTs, endedTs: null,
    outcome: null, model: initialRoute.model, iterations: 0, prefixDigest: initialPrefix.digest, steps: [],
  });
  req.emit({ type: 'turn-start', turnId, ts: startedTs, sessionId, model: initialRoute.model });

  // Module prompt hooks (Phase 2B): fire once per turn, before the first
  // model call. Their appended context rides every call of the turn as
  // extra system messages AFTER the stable prefix — the prefix digest is
  // untouched, and every firing is a trail step (the record never lies by
  // omission about what shaped a proposal).
  const hookContext: string[] = [];
  // Context hygiene (0.95.0): each transient block fills its own slot and
  // the slots are appended in stability order after the blocks are built.
  let hookMemory = '';
  let hookSkills = '';
  let hookDox = '';
  let hookSpaces = '';
  let hookSpace = '';
  let hookSketch = '';
  let hookBench = '';
  let hookAttachments = '';
  for (const point of ['prompt:start', 'prompt:end'] as const) {
    const fired = await runPromptHooks(point, { sessionId, userText: req.userText, model: initialRoute.model });
    hookContext.push(...fired.appended);
    steps.push(...fired.steps);
  }

  // Situated context (Fidelity 5B, from the course-check): the agent
  // lives in this app, so every turn carries a map of it — the spaces
  // that exist, the open space's widgets beside its instructions, and a
  // bounded sketch of the home files. All transient (after the stable
  // prefix, never inside it), all trail-noted, all fail-isolated.
  if (deps.spacesRoster) {
    const rosterStart = Date.now();
    try {
      const roster = deps.spacesRoster();
      if (roster.length) {
        const lines = roster.map((s) => `- ${s.id} — "${s.title}" (icon: ${s.icon}, ${s.widgetCount} widget${s.widgetCount === 1 ? '' : 's'})`);
        hookSpaces = `[spaces]\nThe spaces that exist in this habitat:\n${lines.join('\n')}`;
        steps.push({ kind: 'hook', ts: Date.now(), module: 'core/spaces', hook: 'spaces-roster', status: 'ok', durationMs: Date.now() - rosterStart, note: `${roster.length} spaces` });
      }
    } catch (err) {
      steps.push({ kind: 'hook', ts: Date.now(), module: 'core/spaces', hook: 'spaces-roster', status: 'error', durationMs: Date.now() - rosterStart, note: err instanceof Error ? err.message : 'roster failed' });
    }
  }

  // Space instructions (Phase 3, D-3-3): when the turn names a space, its
  // standing instructions join the transient context alongside the hook
  // contributions — after the stable prefix, never inside it — and the
  // trail notes the injection like any other context shaping. Fidelity
  // 5B: the space's widget roster rides in the same block, so "this
  // space" and "that widget" resolve without a tool call.
  if (req.spaceId && deps.spaceInstructions) {
    const spaceStart = Date.now();
    try {
      const parts: string[] = [];
      const text = deps.spaceInstructions(req.spaceId);
      if (text) parts.push(text);
      let widgetCount = 0;
      if (deps.spaceWidgets) {
        const widgets = deps.spaceWidgets(req.spaceId);
        if (widgets.length) {
          widgetCount = widgets.length;
          parts.push(`Widgets on this space:\n${widgets.map((w) => `- ${w.id} (${w.kind}) — ${w.title}`).join('\n')}`);
        }
      }
      if (parts.length) {
        hookSpace = `[space: ${req.spaceId}]\n${parts.join('\n')}`;
        steps.push({ kind: 'hook', ts: Date.now(), module: 'core/spaces', hook: 'space-instructions', status: 'ok', durationMs: Date.now() - spaceStart, note: widgetCount ? `${req.spaceId} · ${widgetCount} widgets` : req.spaceId });
      }
    } catch (err) {
      steps.push({ kind: 'hook', ts: Date.now(), module: 'core/spaces', hook: 'space-instructions', status: 'error', durationMs: Date.now() - spaceStart, note: err instanceof Error ? err.message : 'space lookup failed' });
    }
  }

  // Memory (Phase 4, D-4-2): the canonical memory files join the
  // transient context on every turn — after the stable prefix, never
  // inside it (the F4 rule) — read fresh at turn start so a correction
  // made in the UI is reflected in this turn, and noted in the trail
  // with names and counts only (the record stays content-free).
  if (deps.memoryFiles) {
    const memStart = Date.now();
    try {
      const files = deps.memoryFiles().filter((f) => f.content.trim());
      if (files.length) {
        let entries = 0;
        let tokens = 0;
        let truncated = false;
        const cap = cfg.memoryInjectMaxChars;
        let used = 0;
        for (const f of files) {
          const block = `[memory: ${f.name}]\n${f.content.replace(/\s+$/, '')}`;
          // Context hygiene (0.95.0): the cap is enforced at the file
          // boundary — a file that would cross it is clipped to what
          // remains and the cut is announced, never silent.
          if (cap > 0 && used + block.length > cap) {
            const room = Math.max(0, cap - used);
            if (room > 0) {
              hookMemory += (hookMemory ? '\n\n' : '') + block.slice(0, room) + `\n(memory truncated at ${cap} chars)`;
              used = cap;
            } else if (hookMemory) {
              hookMemory += `\n(memory truncated at ${cap} chars)`;
            }
            truncated = true;
            break;
          }
          hookMemory += (hookMemory ? '\n\n' : '') + block;
          used += block.length;
          entries += parseMemoryEntries(f.content).length;
          tokens += estimateTokens(f.content);
        }
        steps.push({ kind: 'hook', ts: Date.now(), module: 'core/memory', hook: 'memory-inject', status: 'ok', durationMs: Date.now() - memStart, note: `${files.map((f) => f.name).join(', ')} · ${entries} entries · ~${tokens} tokens${truncated ? ` · truncated at ${cap}` : ''}` });
      }
    } catch (err) {
      steps.push({ kind: 'hook', ts: Date.now(), module: 'core/memory', hook: 'memory-inject', status: 'error', durationMs: Date.now() - memStart, note: err instanceof Error ? err.message : 'memory read failed' });
    }
  }

  // Skills catalog (Phase 4, D-4-5): names + descriptions only, in
  // the transient context. A skill's body enters a turn solely as the
  // agent's own file_read of skills/<id>/SKILL.md — a visible
  // dispatch, never an injection (the F4 rule, applied to skills).
  if (deps.skillCatalog) {
    const skillStart = Date.now();
    try {
      const catalog = deps.skillCatalog();
      if (catalog.length) {
        // Context hygiene (0.95.0): descriptions clip to 60 chars (the
        // Hermes skill_utils convention) — the catalog is an index, the
        // skill file carries the rest.
        const clip = (s: string): string => (s.length > 60 ? `${s.slice(0, 59)}…` : s);
        const lines = catalog.map((s) => `- ${s.name} (${s.id}): ${clip(s.description)}`);
        hookSkills = `[skills catalog]\nSkills are know-how files. When a task matches one, read its full text with file_read at skills/<id>/SKILL.md before applying it.\n${lines.join('\n')}`;
        steps.push({ kind: 'hook', ts: Date.now(), module: 'core/skills', hook: 'skills-catalog', status: 'ok', durationMs: Date.now() - skillStart, note: `${catalog.length} skill${catalog.length === 1 ? '' : 's'}: ${catalog.map((s) => s.id).join(', ')}` });
      }
    } catch (err) {
      steps.push({ kind: 'hook', ts: Date.now(), module: 'core/skills', hook: 'skills-catalog', status: 'error', durationMs: Date.now() - skillStart, note: err instanceof Error ? err.message : 'skills read failed' });
    }
  }

  // Home files sketch (Fidelity 5B): a bounded tree of the writable
  // layer's top levels, so "what's in my files" is answerable from
  // context. Names only — contents still take a deliberate file_read.
  if (deps.homeSketch) {
    const sketchStart = Date.now();
    try {
      const sketch = deps.homeSketch();
      if (sketch && sketch.text) {
        hookSketch = `[files]\n${sketch.text}`;
        steps.push({ kind: 'hook', ts: Date.now(), module: 'core/files', hook: 'home-sketch', status: 'ok', durationMs: Date.now() - sketchStart, note: `${sketch.entries} entries` });
      }
    } catch (err) {
      steps.push({ kind: 'hook', ts: Date.now(), module: 'core/files', hook: 'home-sketch', status: 'error', durationMs: Date.now() - sketchStart, note: err instanceof Error ? err.message : 'sketch failed' });
    }
  }

  // DOX chain (2026-12-17 integration): the private layer's AGENTS.md
  // rail, plus the situated doc when the turn sits in a space or on a
  // bench — the contracts for where the agent is working, in front of
  // it every turn. Transient, trail-noted, fail-isolated, like every
  // other block here.
  if (deps.doxChain) {
    const doxStart = Date.now();
    try {
      const dox = deps.doxChain({ spaceId: req.spaceId, benchId: req.benchId });
      if (dox) {
        hookDox = `[dox]\n${dox.text}`;
        steps.push({ kind: 'hook', ts: Date.now(), module: 'core/dox', hook: 'dox-chain', status: 'ok', durationMs: Date.now() - doxStart, note: dox.note });
      }
    } catch (err) {
      steps.push({ kind: 'hook', ts: Date.now(), module: 'core/dox', hook: 'dox-chain', status: 'error', durationMs: Date.now() - doxStart, note: err instanceof Error ? err.message : 'dox chain failed' });
    }
  }

  // Bench priming (Phase 4 Step 7): charter + brief + bound-module
  // key files, transient only, trail-noted, fail-isolated — the same
  // discipline as every other injection.
  if (req.benchId && deps.benchPriming) {
    const benchStart = Date.now();
    try {
      const priming = deps.benchPriming(req.benchId);
      if (priming) {
        hookBench = priming.text;
        steps.push({ kind: 'hook', ts: Date.now(), module: 'core/starforge', hook: 'bench-priming', status: 'ok', durationMs: Date.now() - benchStart, note: priming.note });
      }
    } catch (err) {
      steps.push({ kind: 'hook', ts: Date.now(), module: 'core/starforge', hook: 'bench-priming', status: 'error', durationMs: Date.now() - benchStart, note: err instanceof Error ? err.message : 'bench priming failed' });
    }
  }

  // Attachments (Fidelity Pass Step 3): the files ride the user entry as
  // metadata; the transient context tells the agent where they live so
  // it can read them with its own tools. Trail-noted, names only.
  // Vision (0.83.0): with a vision-capable model the note says image
  // attachments are shown directly — materialization puts them in
  // front of the model with the message itself.
  if (req.attachments?.length) {
    const lines = req.attachments.map((a) => `- ${a.name} at ${a.path} (${a.size} bytes)`);
    hookAttachments = visionCapable
      ? `[attachments]\nThe user attached files to this message. Image attachments are shown to you directly, with the message itself. Read the others with file_read when they matter:\n${lines.join('\n')}`
      : `[attachments]\nThe user attached files to this message. Read them with file_read when they matter:\n${lines.join('\n')}`;
    steps.push({ kind: 'hook', ts: Date.now(), module: 'core/chat', hook: 'attachments', status: 'ok', durationMs: 0, note: req.attachments.map((a) => a.name).join(', ') });
  }

  // Hook order (0.95.0): transient blocks land most-stable → most-volatile
  // so the prompt's cacheable front survives longest: module prompt hooks
  // (already in hookContext), user, memory, skills, DOX, spaces roster, the open
  // space, home sketch, bench priming, today's date, attachments.
  const todayNow = new Date();
  const todayYmd = `${todayNow.getFullYear()}-${String(todayNow.getMonth() + 1).padStart(2, '0')}-${String(todayNow.getDate()).padStart(2, '0')}`;
  steps.push({ kind: 'hook', ts: Date.now(), module: 'core/chat', hook: 'now', status: 'ok', durationMs: 0, note: todayYmd });
  for (const block of [hookUser, hookMemory, hookSkills, hookDox, hookSpaces, hookSpace, hookSketch, hookBench, `[now] ${todayYmd}`, hookAttachments]) {
    if (block) hookContext.push(block);
  }

  // Compaction (0.86.0): the fixed part of a prompt is its route-specific
  // prefix + transient context + tool schemas. Recompute per effective
  // model (0.107.0) because the prefix carries `Model: <name>`.
  const transientEstimate = hookContext.reduce((n, c) => n + estimateTokens(c), 0);
  const toolsEstimate = estimateTokens(JSON.stringify(toolsPayload()));
  const fixedEstimateFor = (prefixText: string): number => estimateTokens(prefixText) + transientEstimate + toolsEstimate;

  let outcome: TurnOutcome = 'answered';
  let reply = '';
  let iterations = 0;
  let firstCallModel: string | undefined;
  let firstCallDigest: string | undefined;
  /** 0.91.0: provider/engine failure detail for the turn-end event (the
   *  window shows it; the trail keeps its own `turn-error` step). */
  let errorText: string | undefined;
  let turnTokens: number | null = null;
  // Loop-steer guard (0.96.0): per-turn guard state + the nudges it has
  // asked for, which ride the wire as system messages on later iterations.
  const guard = newGuardState();
  const pendingNudges: string[] = [];
  let lengthContinuations = 0;
  let stallContinuations = 0;
  // Detach semantics (Phase 2 Step 4, revised 0.92.0): a turn parked at
  // the consent gate belongs to the gate, not to the client's connection —
  // the gate releases only on a decision. But a Stop is a Stop: the
  // signal is checked on every iteration and passed to every model call
  // and tool dispatch, so pressing Stop ends the turn `stopped` at the
  // next read (after the decision, if it was parked). A user stop is
  // typed (AbortError), never guessed from message text.
  try {
    for (;;) {
      if (req.signal?.aborted) throw new AbortError('turn aborted');
      iterations++;
      // Slash command /nudge (0.101.0): a nudge continues an existing
      // conversation — with nothing on the record there is nothing to
      // continue. Honest turn error, never a silent empty start.
      if (req.command === 'nudge' && iterations === 1 && !session.history.some((m) => !m.command)) {
        throw new Error('nothing to nudge yet — this session has no history to continue from');
      }
      req.emit({ type: 'assistant-turn', turnId, ts: Date.now(), iteration: iterations });
      // Per-invocation route (0.107.0): choose from the history as it will
      // be sent (latest compaction overlay applied), compact under that
      // route's context window, then reconcile against the post-compaction
      // wire before dispatch. A route change re-runs compaction under the
      // newly effective window (at most twice, and never changes models
      // within one call).
      const markerNow = session.compactions?.length ? session.compactions[session.compactions.length - 1] : null;
      let route = routeFor(applyCompactionMarker(session.history, markerNow));
      let prefix = prefixFor(route.model);
      let routeFixed = fixedEstimateFor(prefix.systemText);
      let compaction: Awaited<ReturnType<typeof compactHistory>>;
      for (let reconcile = 0; ; reconcile++) {
        const routeCfg: CaConfig = { ...cfg, contextWindow: route.contextWindow };
        compaction = await compactHistory({ cfg: routeCfg, dataDir: deps.dataDir, chatFn, signal: req.signal, fixedEstimate: routeFixed }, session, steps);
        const nextRoute = routeFor(compaction.wire);
        if (routeKey(nextRoute) === routeKey(route)) break;
        route = nextRoute;
        prefix = prefixFor(route.model);
        routeFixed = fixedEstimateFor(prefix.systemText);
        if (reconcile >= 2) break;
      }
      const est = compaction.est;
      // Slash commands (0.101.0): a `/nudge` row is the record's row; on the
      // wire it becomes a system instruction, never the literal '/nudge' text.
      const wire = compaction.wire.map(commandWireMessage);
      session.lastPromptEstimate = est;
      const messages = assembleMessages(prefix.systemText, wire);
      if (hookContext.length) {
        messages.splice(1, 0, ...hookContext.map((content) => ({ role: 'system' as const, content })));
      }
      // Loop-steer nudges (0.96.0) sit after the context blocks, before
      // the history — they are newer than any hook, older than the talk.
      if (pendingNudges.length) {
        messages.splice(1 + hookContext.length, 0, ...pendingNudges.map((content) => ({ role: 'system' as const, content })));
      }
      if (iterations === 1) {
        // Prompt inspection (Fidelity Step 12): snapshot the prompt
        // exactly as first assembled — prefix, transient sections,
        // history — so the admin surface can show what the model was
        // shown. Fail-isolated: inspection never breaks a turn.
        try {
          const cap = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}\n[truncated for inspection at ${max} chars]` : text);
          const sections = [
            { name: 'Stable prefix (system)', chars: prefix.systemText.length, tokens: estimateTokens(prefix.systemText), text: cap(prefix.systemText, 60_000) },
            ...hookContext.map((content) => {
              const tag = /^\[([^\]]+)\]/.exec(content)?.[1];
              return { name: tag ?? 'Module context', chars: content.length, tokens: estimateTokens(content), text: cap(content, 60_000) };
            }),
            {
              name: wire.length !== session.history.length
                ? `Conversation history as sent (${wire.length} of ${session.history.length} stored messages — compaction applied)`
                : `Conversation history (${session.history.length} messages, incl. this turn's)`,
              chars: wire.reduce((n, m) => n + m.content.length, 0),
              tokens: wire.reduce((n, m) => n + estimateTokens(m.content), 0),
              text: cap(wire.map((m) => `${m.role.toUpperCase()}: ${m.content}`).join('\n\n'), 120_000),
            },
          ];
          await savePromptSnapshotAsync(deps.dataDir, sessionId, {
            ts: Date.now(), turnId, model: route.model, prefixDigest: prefix.digest,
            totalTokens: sections.reduce((n, s) => n + s.tokens, 0), sections,
          });
        } catch { /* inspection is a lens, not a load-bearing wall */ }
      }
      // Reasoning replay (0.94.0): assistant messages carry their stored
      // reasoning trace back to the provider when the policy says so
      // ('auto' = tool_calls turns only). materializeMessages maps one
      // wire message per assembled message, so indices line up.
      const imagePlan = route.vision ? planImageCandidates(deps.dataDir, messages, cfg.visionMaxAgeMessages) : undefined;
      const callMessages = materializeMessages(deps.dataDir, messages, route.vision, cfg.visionMaxAgeMessages, imagePlan);
      for (let i = 0; i < callMessages.length && i < messages.length; i++) {
        const src = messages[i];
        if (src.role !== 'assistant') continue;
        const trace = replayReasoningFor(src, cfg.replayReasoning);
        if (trace) callMessages[i].reasoning = trace;
      }
      if (firstCallModel === undefined) {
        firstCallModel = route.model;
        firstCallDigest = prefix.digest;
      }
      const result: CallResult = await chatFn({
        url: route.url, model: route.model, messages: callMessages, dataDir: deps.dataDir, signal: req.signal,
        tools: toolsPayload(),
        onDelta: (text) => req.emit({ type: 'assistant-delta', turnId, ts: Date.now(), text }),
        onReasoning: (text) => req.emit({ type: 'assistant-reasoning-delta', turnId, ts: Date.now(), text }),
        maxOutputTokens: cfg.maxOutputTokens, temperature: cfg.temperature,
        stallMs: cfg.providerStallMs, maxAttempts: cfg.providerMaxAttempts,
        retryBaseMs: cfg.providerRetryBaseMs, retryMaxMs: cfg.providerRetryMaxMs,
        // 0.105.0: the calibrated prompt estimate feeds the adaptive stall
        // budget (providerStallMs 0 = derive; an explicit value ignores it).
        promptTokensEstimate: est,
      });
      // Provider transport hardening (0.88.0): a reply cut off by the token
      // cap is recorded, never silently completed — the trail note is the
      // signal; the reply itself is left exactly as the model produced it.
      const turnStep: TrailStep = {
        kind: 'assistant-turn', ts: Date.now(), call: result.facts,
        route: route.kind, model: route.model, contextWindow: route.contextWindow,
      };
      const callNotes: string[] = [];
      if (result.facts.finishReason === 'length') callNotes.push('finish_reason=length');
      if (result.incomplete) {
        const dropped = result.incomplete.droppedTools;
        callNotes.push(`stream interrupted (${result.incomplete.reason}) after partial output${dropped.length ? `; dropped ${dropped.length} tool-call fragment(s): ${dropped.join(', ')}` : ''}`);
      }
      // Cache warmth (0.95.0): free observability — a real prompt (over
      // 10k tokens) that cached nothing says so in the trail.
      if (result.facts.promptTokens !== null && result.facts.promptTokens > 10_000 && (result.facts.cachedTokens ?? 0) === 0) callNotes.push('cache: cold');
      if (callNotes.length) turnStep.note = callNotes.join('; ');
      steps.push(turnStep);
      // Compaction calibration (0.86.0): pair the provider's real
      // figure with the estimate recorded for this call (set above),
      // so the next estimate is calibrated, not folklore. Persisted
      // by the saveSession calls below, on both branches.
      if (result.facts.promptTokens !== null) session.lastPromptTokens = result.facts.promptTokens;
      if (result.facts.promptTokens !== null || result.facts.completionTokens !== null) {
        turnTokens = (turnTokens ?? 0) + (result.facts.promptTokens ?? 0) + (result.facts.completionTokens ?? 0);
      }

      // Interrupted streams (0.105.0): the provider stream was cut after
      // partial output reached the window. Keep what streamed, drop any
      // half-received tool call, nudge the model to continue, re-call —
      // bounded. Past the cap the turn ends with an honest error (the
      // catch clears any fragment marker and keeps what the user saw).
      if (result.incomplete) {
        if (stallContinuations < MAX_STALL_CONTINUATIONS) {
          stallContinuations += 1;
          if (result.content.trim().length > 0) {
            session.history.push({
              role: 'assistant', content: result.content,
              ...(result.reasoning ? { reasoning: result.reasoning } : {}),
              continuationFragment: true,
            });
            await saveSessionAsync(deps.dataDir, session);
          }
          pendingNudges.push(result.incomplete.droppedTools.length ? STALL_CONTINUATION_NUDGE + STALL_DROPPED_TOOL_NOTE : STALL_CONTINUATION_NUDGE);
          if (pendingNudges.length > 4) pendingNudges.shift();
          steps.push({ kind: 'guard', ts: Date.now(), status: 'ok', note: `stream interrupted after partial output — continuation nudge (${stallContinuations}/${MAX_STALL_CONTINUATIONS})` });
          continue;
        }
        throw new Error(`the provider stream was interrupted after partial output (${result.incomplete.reason}) and ${MAX_STALL_CONTINUATIONS} continuation attempts did not complete the reply`);
      }

      if (result.toolCalls.length === 0) {
        // Truncated-empty reply (0.100.0): finish_reason=length with no
        // content and no tool calls is NOT an answer — the model spent its
        // whole reply budget inside reasoning (2x observed: 8,192 completion
        // tokens, 54 s, empty content, finish_reason=length). Nudge once and
        // re-call; a second empty-truncated call ends the turn with an
        // honest error (the window shows it with Retry).
        if (result.facts.finishReason === 'length' && result.content.trim().length === 0) {
          if (lengthContinuations < MAX_LENGTH_CONTINUATIONS) {
            lengthContinuations += 1;
            pendingNudges.push(LENGTH_CONTINUATION_NUDGE);
            if (pendingNudges.length > 4) pendingNudges.shift();
            steps.push({ kind: 'guard', ts: Date.now(), status: 'ok', note: `finish_reason=length with empty reply — continuation nudge (${lengthContinuations}/${MAX_LENGTH_CONTINUATIONS})` });
            continue;
          }
          throw new Error(`the model spent its whole reply budget (${result.facts.completionTokens ?? 'unknown'} tokens) inside reasoning and produced no answer (finish_reason=length)`);
        }
        // Stitch any interrupted-stream fragments into the one answer row.
        const frags = takeTrailingFragments(session.history);
        reply = frags.map((f) => f.content).join('') + result.content;
        const reasoning = frags.map((f) => f.reasoning ?? '').join('') + (result.reasoning ?? '');
        session.history.push({ role: 'assistant', content: reply, ...(reasoning ? { reasoning } : {}) });
        await saveSessionAsync(deps.dataDir, session);
        break;
      }

      const toolFrags = takeTrailingFragments(session.history);
      const toolContent = toolFrags.map((f) => f.content).join('') + result.content;
      const toolReasoning = toolFrags.map((f) => f.reasoning ?? '').join('') + (result.reasoning ?? '');
      session.history.push({
        role: 'assistant',
        content: toolContent,
        ...(toolReasoning ? { reasoning: toolReasoning } : {}),
        tool_calls: result.toolCalls.map((tc) => ({ id: tc.id, type: 'function' as const, function: { name: tc.name, arguments: tc.arguments } })),
      });
      await saveSessionAsync(deps.dataDir, session);

      // Parallel safe-tool dispatch (0.87.0). Prepare in model order (parse
      // args, run dispatch:pre hooks — they may rewrite args and must stay
      // ordered), then let planToolRuns split the batch: consecutive runs of
      // `parallel`-marked non-gated calls go through a bounded pool
      // (cfg.toolParallelMax), everything else runs serially exactly as
      // before. Steps, events and tool messages still commit in model order;
      // the batch saves the session once per run.
      const prepared: PreparedToolCall[] = [];
      for (const tc of result.toolCalls) {
        const manifest = toolByName(tc.name);
        let args: Record<string, unknown> = {};
        let argsError: string | undefined;
        // Latent nits (0.98.0): malformed arguments used to become {} and
        // then the tool's own "path required" error. Now the model is told
        // plainly and the call is never dispatched (or hooked).
        try {
          const parsed = JSON.parse(tc.arguments || '{}') as unknown;
          if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
            argsError = 'the arguments must be a JSON object';
          } else {
            args = parsed as Record<string, unknown>;
          }
        } catch (err) {
          argsError = err instanceof Error ? err.message : 'JSON parse failed';
        }
        if (manifest && !argsError) {
          const preHooks = await runDispatchHooks('dispatch:pre', { tool: manifest.name, args });
          steps.push(...preHooks.steps);
        }
        prepared.push({ tc, manifest: manifest ?? null, args, ...(argsError ? { argsError } : {}) });
      }
      // Loop-steer guard (0.96.0, item 10): feed this iteration's calls in
      // model order. A verdict queues a nudge for the NEXT model call and
      // lands a trail step — soft steering, never a stop.
      for (const p of prepared) {
        const verdict = guardCall(guard, p.tc.name, p.args);
        if (!verdict) continue;
        pendingNudges.push(verdict.nudge);
        if (pendingNudges.length > 4) pendingNudges.shift();
        steps.push({ kind: 'guard', ts: Date.now(), tool: p.tc.name, status: 'ok', note: verdict.note });
      }
      const toolCtx: ToolContext = { dataDir: deps.dataDir, system: deps.system, sessionId, runnerUrl: cfg.runnerUrl, vision: visionCapable, signal: req.signal, ...(deps.shellIntent ? { shellIntent: deps.shellIntent } : {}) };
      const dispatchEvents: DispatchEvents = {
        onDispatchStart: (tool, callId, summary, argsText) => req.emit({ type: 'dispatch-start', turnId, ts: Date.now(), tool, callId, ...(summary ? { argsSummary: summary } : {}), ...(argsText !== undefined ? { args: argsText } : {}) }),
        onHold: (tool, callId, reason) => { req.emit({ type: 'hold', turnId, ts: Date.now(), tool, callId, reason }); },
        onHoldReleased: (tool, callId, actor, waitMs, approved) => req.emit({ type: 'hold-released', turnId, ts: Date.now(), tool, callId, actor, waitMs, approved }),
        onDispatch: (tool, callId, status, durationMs, output) => req.emit({ type: 'dispatch', turnId, ts: Date.now(), tool, callId, status, durationMs, ...(output !== undefined ? { output } : {}) }),
      };
      for (const run of planToolRuns(prepared)) {
        const outcomes: (DispatchOutcome | null)[] = [];
        if (run.parallel) {
          outcomes.push(...await runPool(run.calls, cfg.toolParallelMax, (p) => dispatchTool(p.manifest!, p.tc.id, turnId, sessionId, p.args, toolCtx, gate, dispatchEvents)));
        } else {
          for (const p of run.calls) {
            outcomes.push(p.manifest && !p.argsError ? await dispatchTool(p.manifest, p.tc.id, turnId, sessionId, p.args, toolCtx, gate, dispatchEvents) : null);
          }
        }
        // Commit in model order: steps, post hooks, the tool message.
        for (let i = 0; i < run.calls.length; i++) {
          const p = run.calls[i];
          const outcomeDispatch = outcomes[i];
          if (p.argsError) {
            // 0.98.0: malformed tool arguments never reach the tool — the
            // model gets a plain statement of the fault and the call is
            // recorded as an error dispatch, unhooked and unrun.
            session.history.push({ role: 'tool', tool_call_id: p.tc.id, content: `Arguments were not valid JSON: ${p.argsError}` });
            steps.push({ kind: 'dispatch', ts: Date.now(), tool: p.tc.name, status: 'error', durationMs: 0, note: 'arguments were not valid JSON — not dispatched' });
            continue;
          }
          if (!p.manifest || !outcomeDispatch) {
            session.history.push({ role: 'tool', tool_call_id: p.tc.id, content: `Unknown tool: ${p.tc.name}` });
            continue;
          }
          steps.push(...outcomeDispatch.steps);
          const dispatchStatus = outcomeDispatch.steps.find((s) => s.kind === 'dispatch')?.status ?? 'ok';
          const postHooks = await runDispatchHooks('dispatch:post', { tool: p.manifest.name, args: p.args, resultText: outcomeDispatch.resultText, status: dispatchStatus });
          steps.push(...postHooks.steps);
          let finalText = postHooks.appended.length ? `${outcomeDispatch.resultText}\n${postHooks.appended.join('\n')}` : outcomeDispatch.resultText;
          // Global tool-result cap (0.89.0): one oversized result no longer
          // rides in history whole. The full text spills to
          // L1/workspaces/spill/<turnId>-<callId>-<tool>.txt; the message
          // keeps the first 20k chars plus a pointer the model can follow.
          if (cfg.maxToolResultChars > 0 && finalText.length > cfg.maxToolResultChars) {
            const full = finalText;
            const preview = full.slice(0, SPILL_PREVIEW_CHARS);
            const more = full.length - preview.length;
            const safeCall = p.tc.id.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 64) || 'call';
            const spillName = `${turnId}-${safeCall}-${p.manifest.name}.txt`;
            try {
              fs.mkdirSync(path.join(deps.dataDir, 'workspaces', 'spill'), { recursive: true });
              fs.writeFileSync(path.join(deps.dataDir, 'workspaces', 'spill', spillName), full, 'utf8');
              finalText = `${preview}\n[…] tool result truncated: ${more} more chars — full output saved to L1/workspaces/spill/${spillName} (read it with file_read)`;
              steps.push({ kind: 'hook', ts: Date.now(), module: 'core/results', hook: 'spill', status: 'ok', durationMs: 0, note: `${p.manifest.name} result ${full.length} chars → L1/workspaces/spill/${spillName}` });
            } catch (err) {
              finalText = `${preview}\n[…] tool result truncated: ${more} more chars (the full output could not be saved: ${err instanceof Error ? err.message : 'unknown'})`;
              steps.push({ kind: 'hook', ts: Date.now(), module: 'core/results', hook: 'spill', status: 'error', durationMs: 0, note: err instanceof Error ? err.message : 'spill failed' });
            }
          }
          session.history.push({ role: 'tool', tool_call_id: p.tc.id, content: finalText, ...(outcomeDispatch.image ? { imageRef: outcomeDispatch.image } : {}) });
        }
        await saveSessionAsync(deps.dataDir, session);
      }
    }
  } catch (err) {
    const aborted = isAbortError(err);
    outcome = aborted ? 'stopped' : 'error';
    if (!aborted) errorText = (err instanceof Error ? err.message : 'unknown error').slice(0, 500);
    steps.push({ kind: 'turn-error', ts: Date.now(), status: err instanceof Error ? err.message : 'unknown error' });
    // Interrupted-stream fragments (0.105.0): a turn that ends before its
    // continuation completed keeps what actually streamed as visible
    // assistant content — the marker is cleared so it never outlives the
    // turn (the window renders the partial; a continue picks it up).
    if (session.history.some((m) => m.continuationFragment)) {
      for (const m of session.history) if (m.continuationFragment) delete m.continuationFragment;
      try { await saveSessionAsync(deps.dataDir, session); } catch { /* best effort */ }
    }
    // the user message stays in history (saved above); no assistant message is invented
  }

  const finished: TrailRecord = {
    turnId, sessionId, state: 'finished', startedTs, endedTs: Date.now(),
    outcome, model: firstCallModel ?? initialRoute.model, iterations,
    prefixDigest: firstCallDigest ?? initialPrefix.digest, tokens: turnTokens,
    ...(req.command ? { command: req.command } : {}), steps,
  };
  trail.append(finished);
  req.emit({ type: 'turn-end', turnId, ts: Date.now(), outcome, ...(errorText ? { error: errorText } : {}) });
  return { turnId, sessionId, outcome, reply };
}

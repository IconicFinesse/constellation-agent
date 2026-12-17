// The turn loop. One state model: the session history + the trail are the
// truth, committed at the write; anything a UI shows is a projection of
// these records. The loop iterates model call -> dispatches -> model call
// until the model answers without tool calls. NO global watchdog and NO
// iteration cap that can kill a healthy turn (Brauk's ruling, carried from
// v1) — timeouts live in per-tool manifests, the consent gate can hold a
// dispatch, and a turn ends when it answers, errors, or is stopped.
import { CaConfig } from './config';
import { TrailStore } from './trail';
import { TrailRecord, TrailStep, TurnEvent, TurnOutcome } from './types';
import { buildPrefix, assembleMessages, IDENTITY_V1 } from './prefix';
import { streamChat, CallResult } from './provider';
import { loadSession, saveSession, newSessionId } from './sessions';
import { toolByName, toolsPayload, toolManifestDigest } from './tools';
import { dispatchTool } from './dispatch';
import { GateBroker } from './gate';
import { runPromptHooks, runDispatchHooks } from './modules';
import { parseMemoryEntries, estimateTokens } from './memory';

export type StreamChatFn = typeof streamChat;

export interface TurnDeps {
  cfg: CaConfig;
  l1Dir: string;
  l2Dir: string;
  gate?: GateBroker;
  chatFn?: StreamChatFn;
  /** Phase 3: resolves a space's agent instructions for the transient
   *  context (null when the space carries none). */
  spaceInstructions?: (spaceId: string) => string | null;
  /** Phase 4: the canonical memory files (name + content), read fresh
   *  each turn so an admin correction lands in the very next turn. */
  memoryFiles?: () => { name: string; content: string }[];
  /** Phase 4: the skills catalog (id + name + description). Bodies are
   *  never injected — the agent reads a skill file deliberately. */
  skillCatalog?: () => { id: string; name: string; description: string }[];
  /** Phase 4 (Starforge): priming for the bench a turn belongs to —
   *  charter + brief + bound-module key files, assembled server-side. */
  benchPriming?: (benchId: string) => { text: string; note: string } | null;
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
}

export interface TurnResult {
  turnId: string;
  sessionId: string;
  outcome: TurnOutcome;
  reply: string;
}

export async function runTurn(deps: TurnDeps, req: TurnRequest): Promise<TurnResult> {
  const { cfg } = deps;
  const chatFn = deps.chatFn ?? streamChat;
  const gate = deps.gate ?? new GateBroker();
  const trail = new TrailStore(deps.l2Dir, cfg.trailRingSize);
  const sessionId = req.sessionId ?? newSessionId();
  const session = loadSession(deps.l2Dir, sessionId);
  const turnId = `t-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
  const manifestDigest = toolManifestDigest();
  const { systemText, digest } = buildPrefix({ identity: IDENTITY_V1, model: cfg.model, toolManifestDigest: manifestDigest });
  const startedTs = Date.now();
  const steps: TrailStep[] = [];

  session.history.push({ role: 'user', content: req.userText });
  saveSession(deps.l2Dir, session); // durable BEFORE the call — an interrupted turn still tells the truth

  trail.append({
    turnId, sessionId, state: 'started', startedTs, endedTs: null,
    outcome: null, model: cfg.model, iterations: 0, prefixDigest: digest, steps: [],
  });
  req.emit({ type: 'turn-start', turnId, ts: startedTs, sessionId, model: cfg.model });

  // Module prompt hooks (Phase 2B): fire once per turn, before the first
  // model call. Their appended context rides every call of the turn as
  // extra system messages AFTER the stable prefix — the prefix digest is
  // untouched, and every firing is a trail step (the record never lies by
  // omission about what shaped a proposal).
  const hookContext: string[] = [];
  for (const point of ['prompt:start', 'prompt:end'] as const) {
    const fired = await runPromptHooks(point, { sessionId, userText: req.userText, model: cfg.model });
    hookContext.push(...fired.appended);
    steps.push(...fired.steps);
  }

  // Space instructions (Phase 3, D-3-3): when the turn names a space, its
  // standing instructions join the transient context alongside the hook
  // contributions — after the stable prefix, never inside it — and the
  // trail notes the injection like any other context shaping.
  if (req.spaceId && deps.spaceInstructions) {
    const spaceStart = Date.now();
    try {
      const text = deps.spaceInstructions(req.spaceId);
      if (text) {
        hookContext.push(`[space: ${req.spaceId}]\n${text}`);
        steps.push({ kind: 'hook', ts: Date.now(), module: 'core/spaces', hook: 'space-instructions', status: 'ok', durationMs: Date.now() - spaceStart, note: req.spaceId });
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
        for (const f of files) {
          hookContext.push(`[memory: ${f.name}]\n${f.content.replace(/\s+$/, '')}`);
          entries += parseMemoryEntries(f.content).length;
          tokens += estimateTokens(f.content);
        }
        steps.push({ kind: 'hook', ts: Date.now(), module: 'core/memory', hook: 'memory-inject', status: 'ok', durationMs: Date.now() - memStart, note: `${files.map((f) => f.name).join(', ')} · ${entries} entries · ~${tokens} tokens` });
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
        const lines = catalog.map((s) => `- ${s.name} (${s.id}): ${s.description}`);
        hookContext.push(`[skills catalog]\nSkills are know-how files. When a task matches one, read its full text with file_read at skills/<id>/SKILL.md before applying it.\n${lines.join('\n')}`);
        steps.push({ kind: 'hook', ts: Date.now(), module: 'core/skills', hook: 'skills-catalog', status: 'ok', durationMs: Date.now() - skillStart, note: `${catalog.length} skill${catalog.length === 1 ? '' : 's'}: ${catalog.map((s) => s.id).join(', ')}` });
      }
    } catch (err) {
      steps.push({ kind: 'hook', ts: Date.now(), module: 'core/skills', hook: 'skills-catalog', status: 'error', durationMs: Date.now() - skillStart, note: err instanceof Error ? err.message : 'skills read failed' });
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
        hookContext.push(priming.text);
        steps.push({ kind: 'hook', ts: Date.now(), module: 'core/starforge', hook: 'bench-priming', status: 'ok', durationMs: Date.now() - benchStart, note: priming.note });
      }
    } catch (err) {
      steps.push({ kind: 'hook', ts: Date.now(), module: 'core/starforge', hook: 'bench-priming', status: 'error', durationMs: Date.now() - benchStart, note: err instanceof Error ? err.message : 'bench priming failed' });
    }
  }

  let outcome: TurnOutcome = 'answered';
  let reply = '';
  let iterations = 0;
  // Detach semantics (Phase 2 Step 4): once a turn parks at the consent gate,
  // it belongs to the gate, not to the client's connection. If the client
  // vanishes mid-hold, the turn detaches — the client signal stops governing
  // it — and it runs to completion whenever the decision arrives, settling
  // into the session record for whatever window opens next.
  let detached = false;
  try {
    for (;;) {
      if (!detached && req.signal?.aborted) throw new Error('turn aborted');
      iterations++;
      req.emit({ type: 'assistant-turn', turnId, ts: Date.now(), iteration: iterations });
      const messages = assembleMessages(systemText, session.history);
      if (hookContext.length) {
        messages.splice(1, 0, ...hookContext.map((content) => ({ role: 'system' as const, content })));
      }
      const result: CallResult = await chatFn({
        url: cfg.providerUrl, model: cfg.model, messages, l1Dir: deps.l1Dir, signal: detached ? undefined : req.signal,
        tools: toolsPayload(),
        onDelta: (text) => req.emit({ type: 'assistant-delta', turnId, ts: Date.now(), text }),
      });
      steps.push({ kind: 'assistant-turn', ts: Date.now(), call: result.facts });

      if (result.toolCalls.length === 0) {
        reply = result.content;
        session.history.push({ role: 'assistant', content: reply });
        saveSession(deps.l2Dir, session);
        break;
      }

      session.history.push({
        role: 'assistant',
        content: result.content,
        tool_calls: result.toolCalls.map((tc) => ({ id: tc.id, type: 'function' as const, function: { name: tc.name, arguments: tc.arguments } })),
      });
      saveSession(deps.l2Dir, session);

      for (const tc of result.toolCalls) {
        const manifest = toolByName(tc.name);
        let args: Record<string, unknown> = {};
        try { args = JSON.parse(tc.arguments || '{}') as Record<string, unknown>; } catch { /* malformed args become an error result below */ }
        if (!manifest) {
          session.history.push({ role: 'tool', tool_call_id: tc.id, content: `Unknown tool: ${tc.name}` });
          continue;
        }
        const preHooks = await runDispatchHooks('dispatch:pre', { tool: manifest.name, args });
        steps.push(...preHooks.steps);
        const outcomeDispatch = await dispatchTool(manifest, tc.id, turnId, sessionId, args, { l2Dir: deps.l2Dir, runnerUrl: cfg.runnerUrl }, gate, {
          onDispatchStart: (tool, callId) => req.emit({ type: 'dispatch-start', turnId, ts: Date.now(), tool, callId }),
          onHold: (tool, callId, reason) => { detached = true; req.emit({ type: 'hold', turnId, ts: Date.now(), tool, callId, reason }); },
          onHoldReleased: (tool, callId, actor, waitMs, approved) => req.emit({ type: 'hold-released', turnId, ts: Date.now(), tool, callId, actor, waitMs, approved }),
          onDispatch: (tool, callId, status, durationMs) => req.emit({ type: 'dispatch', turnId, ts: Date.now(), tool, callId, status: status as 'ok' | 'error' | 'held', durationMs }),
        });
        steps.push(...outcomeDispatch.steps);
        const dispatchStatus = outcomeDispatch.steps.find((s) => s.kind === 'dispatch')?.status ?? 'ok';
        const postHooks = await runDispatchHooks('dispatch:post', { tool: manifest.name, args, resultText: outcomeDispatch.resultText, status: dispatchStatus });
        steps.push(...postHooks.steps);
        const finalText = postHooks.appended.length ? `${outcomeDispatch.resultText}\n${postHooks.appended.join('\n')}` : outcomeDispatch.resultText;
        session.history.push({ role: 'tool', tool_call_id: tc.id, content: finalText });
        saveSession(deps.l2Dir, session);
      }
    }
  } catch (err) {
    const aborted = err instanceof Error && /abort/i.test(err.message);
    outcome = aborted ? 'stopped' : 'error';
    steps.push({ kind: 'turn-error', ts: Date.now(), status: err instanceof Error ? err.message : 'unknown error' });
    // the user message stays in history (saved above); no assistant message is invented
  }

  const finished: TrailRecord = {
    turnId, sessionId, state: 'finished', startedTs, endedTs: Date.now(),
    outcome, model: cfg.model, iterations, prefixDigest: digest, steps,
  };
  trail.append(finished);
  req.emit({ type: 'turn-end', turnId, ts: Date.now(), outcome });
  return { turnId, sessionId, outcome, reply };
}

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

export type StreamChatFn = typeof streamChat;

export interface TurnDeps {
  cfg: CaConfig;
  l1Dir: string;
  l2Dir: string;
  gate?: GateBroker;
  chatFn?: StreamChatFn;
}

export interface TurnRequest {
  sessionId?: string;
  userText: string;
  signal?: AbortSignal;
  emit: (ev: TurnEvent) => void;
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
        const outcomeDispatch = await dispatchTool(manifest, tc.id, turnId, sessionId, args, { l2Dir: deps.l2Dir, runnerUrl: cfg.runnerUrl }, gate, {
          onDispatchStart: (tool, callId) => req.emit({ type: 'dispatch-start', turnId, ts: Date.now(), tool, callId }),
          onHold: (tool, callId, reason) => { detached = true; req.emit({ type: 'hold', turnId, ts: Date.now(), tool, callId, reason }); },
          onHoldReleased: (tool, callId, actor, waitMs, approved) => req.emit({ type: 'hold-released', turnId, ts: Date.now(), tool, callId, actor, waitMs, approved }),
          onDispatch: (tool, callId, status, durationMs) => req.emit({ type: 'dispatch', turnId, ts: Date.now(), tool, callId, status: status as 'ok' | 'error' | 'held', durationMs }),
        });
        steps.push(...outcomeDispatch.steps);
        session.history.push({ role: 'tool', tool_call_id: tc.id, content: outcomeDispatch.resultText });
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

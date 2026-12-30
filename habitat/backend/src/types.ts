// CA 2.0 engine contracts — the event vocabulary and trail record shape.
// These types are the Phase 1 foundation: v1's audits (AUD-ENGINE-STALL-001/002,
// AUD-PERF-001, bundle 1) are written in this vocabulary, and the trail's shape
// bugs in v1 are why these contracts are typed and validated at runtime.

/** What a turn can end as (0.98.0): exactly what the engine sets. The old
 *  wider v1 vocabulary ('held', 'stalled', 'display-refused') was never
 *  emitted here — a hold ends in an answer, an error or a stop. */
export type TurnOutcome = 'answered' | 'error' | 'stopped';

/** Events emitted by the turn loop, in v1's proven vocabulary. */
export type TurnEvent =
  | { type: 'turn-start'; turnId: string; ts: number; sessionId: string; model: string }
  | { type: 'assistant-turn'; turnId: string; ts: number; iteration: number }
  | { type: 'assistant-delta'; turnId: string; ts: number; text: string }
  | { type: 'assistant-reasoning-delta'; turnId: string; ts: number; text: string }
  | { type: 'dispatch-start'; turnId: string; ts: number; tool: string; callId: string; argsSummary?: string; args?: string }
  | { type: 'dispatch'; turnId: string; ts: number; tool: string; callId: string; status: 'ok' | 'error' | 'held' | 'stopped' | 'timeout'; durationMs: number; output?: string }
  | { type: 'hold'; turnId: string; ts: number; tool: string; callId: string; reason: string }
  | { type: 'hold-released'; turnId: string; ts: number; tool: string; callId: string; actor: string; waitMs: number; approved: boolean }
  | { type: 'turn-end'; turnId: string; ts: number; outcome: TurnOutcome; error?: string };

/** Per-model-call facts. Every field is nullable-honest: null means the
 *  provider reported nothing, which is a different fact from zero. */
export interface ModelCallFacts {
  ttftMs: number | null;
  generationMs: number | null;
  promptTokens: number | null;
  cachedTokens: number | null;
  completionTokens: number | null;
  providerHost: string | null;
  httpStatus: number | null;
  /** Provider transport hardening (0.88.0): `choices[0].finish_reason` as
   *  the provider reported it ("stop", "length", …). Absent on records
   *  written by earlier builds — readers treat absence as null. */
  finishReason?: string | null;
  /** 0.88.0: how many attempts the call took (1 = succeeded first try). */
  attempts?: number | null;
}

/** One trail step — a dispatch, a model call, a hold, a hook firing, or a
 *  turn boundary. Hook steps (Phase 2B) carry the module id and hook point:
 *  the trail records that a hook shaped a turn, never the content it added
 *  (the trail stays content-free; effects are visible in the session). */
export interface TrailStep {
  kind: 'assistant-turn' | 'dispatch' | 'hold' | 'hold-released' | 'turn-error' | 'stalled' | 'hook' | 'guard';
  ts: number;
  tool?: string;
  status?: string;
  durationMs?: number;
  call?: ModelCallFacts;
  /** Dedicated vision routing (0.107.0): the actual per-invocation route,
   *  model and effective context window. Absent on pre-0.107 records. */
  route?: 'main' | 'vision';
  model?: string;
  contextWindow?: number;
  sandboxTaskId?: string | null;
  sandboxExitCode?: number | null;
  module?: string;
  hook?: string;
  note?: string;
}

/** One finished (or started) turn record in the durable trail.
 *  Started/finished pairing: a turn writes `started` before its first model
 *  call and `finished` on completion, sharing turnId. An orphan `started`
 *  record IS the stall signature. The trail is content-free by design:
 *  timings, tool names, outcomes, sizes — never message text or prompts. */
export interface TrailRecord {
  turnId: string;
  sessionId: string;
  state: 'started' | 'finished';
  startedTs: number;
  endedTs: number | null;
  outcome: TurnOutcome | null;
  model: string;
  iterations: number;
  prefixDigest: string | null;
  /** Total wire tokens for the turn (prompt + completion, summed over
   *  iterations) as reported by the provider; null when the provider
   *  reported no usage. Absent on records written before Parity
   *  Batch 13 — readers treat absence as null. */
  tokens?: number | null;
  /** Slash command that started this turn (0.101.0) — e.g. 'nudge'.
   *  Absent on ordinary user-message turns. */
  command?: string;
  steps: TrailStep[];
}

const OUTCOMES: ReadonlySet<string> = new Set(['answered', 'error', 'stopped']);

/** Runtime validation for trail records — the server-side strictness v1
 *  learned to add. Returns an error string, or null when the record is valid. */
export function validateTrailRecord(r: unknown): string | null {
  if (typeof r !== 'object' || r === null) return 'record is not an object';
  const rec = r as Record<string, unknown>;
  if (typeof rec.turnId !== 'string' || rec.turnId.length === 0) return 'turnId missing';
  if (typeof rec.sessionId !== 'string') return 'sessionId missing';
  if (rec.state !== 'started' && rec.state !== 'finished') return 'state invalid';
  if (typeof rec.startedTs !== 'number') return 'startedTs invalid';
  if (rec.endedTs !== null && typeof rec.endedTs !== 'number') return 'endedTs invalid';
  if (rec.outcome !== null && (typeof rec.outcome !== 'string' || !OUTCOMES.has(rec.outcome))) return 'outcome invalid';
  if (typeof rec.model !== 'string') return 'model missing';
  if (typeof rec.iterations !== 'number' || rec.iterations < 0) return 'iterations invalid';
  if (rec.prefixDigest !== null && typeof rec.prefixDigest !== 'string') return 'prefixDigest invalid';
  if (rec.tokens !== undefined && rec.tokens !== null && (typeof rec.tokens !== 'number' || rec.tokens < 0)) return 'tokens invalid';
  if (rec.command !== undefined && (typeof rec.command !== 'string' || rec.command.length === 0)) return 'command invalid';
  if (!Array.isArray(rec.steps)) return 'steps missing';
  return null;
}

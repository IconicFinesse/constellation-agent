// Compaction (0.86.0, plan ca-compaction-plan-2026-12-20, D-C-1..5).
//
// The provider's context window is a hard ceiling the engine cannot
// repeal — the only choice is whether the prompt's approach to it is
// managed or the session bricks against it (2026-12-20: a session
// died at 508,353 measured tokens against a 512k window, and every
// later call 400'd). Compaction manages the approach. It is NOT a
// cap on the agent's work: nothing stops a turn, truncates a reply,
// or limits iterations. It shapes what a call carries.
//
// It lives in the materialization layer, beside vision: the STORED
// history is never rewritten. Elision rewrites only the wire copy; a
// compaction marker overlays the covered span while full history remains
// beneath it, byte for byte.
import { ChatMessage } from './prefix';
import { estimateTokens } from './memory';
import { CompactionMarker } from './sessions';
import { renderContinuity } from './continuity';

/** D-C-2: act when the estimated prompt crosses this share of the
 *  configured window (the engine now reads cfg.compactionThresholdRatio,
 *  default 0.85; this const stays the documented default). */
export const COMPACTION_TRIGGER_RATIO = 0.85;
/** D-C-3: the most recent messages are never elided or lightly covered —
 *  the working surface of the conversation stays verbatim. */
export const PROTECTED_TAIL_MESSAGES = 20;
/** D-C-4: tool results longer than this (characters) are elidable
 *  once outside the protected tail. */
export const ELISION_MIN_CHARS = 8000;
/** 0.90.0: the protected tail is token-budgeted — it grows back from
 *  the end until it reaches max(TAIL_MIN_TOKENS, 0.05 × window) tokens
 *  (hard stop at 0.20 × window) but never shrinks below the last
 *  TAIL_FLOOR_MESSAGES messages. */
export const TAIL_MIN_TOKENS = 10_000;
export const TAIL_FLOOR_MESSAGES = 8;
/** 0.90.0/0.102.0: extraction input is chunked at this many characters
 *  on message boundaries — one extractor call per chunk. */
export const DIGEST_CHUNK_CHARS = 160_000;

// The old prose-digest path is retired (0.102.0): a legacy overlay keeps
// rendering its stored `digest`; new compactions are typed only, through
// compactor.ts and continuity.ts. No prose instruction or serializer lives here.

/** Token estimate for one history message: content plus the tool-call
 *  payloads riding on it. */
export function messageTokens(m: ChatMessage): number {
  let n = estimateTokens(m.content ?? '');
  if (m.tool_calls?.length) n += estimateTokens(JSON.stringify(m.tool_calls));
  return n;
}

export function wireTokens(messages: ChatMessage[], fixedTokens: number): number {
  let total = fixedTokens;
  for (const m of messages) total += messageTokens(m);
  return total;
}

/** Calibrate a raw estimate against the provider's own last report:
 *  the estimator's bias (it undercounted a tool-heavy history by ~25%
 *  on 2026-12-20) is learned per session instead of argued with. */
export function calibratedEstimate(rawEstimate: number, anchor: { lastPromptTokens?: number | null; lastPromptEstimate?: number | null }): number {
  if (anchor.lastPromptTokens && anchor.lastPromptEstimate && anchor.lastPromptEstimate > 0) {
    return Math.round(rawEstimate * (anchor.lastPromptTokens / anchor.lastPromptEstimate));
  }
  return rawEstimate;
}

/** The wire history with the latest digest marker applied: the
 *  covered span is replaced by the digest, as a system message at
 *  the head of the history segment. No marker — the history as-is. */
export function applyCompactionMarker(history: ChatMessage[], marker: CompactionMarker | null): ChatMessage[] {
  if (!marker || marker.coversUntil <= 0) return history;
  // Typed markers re-render from state; the cached digest exists for old
  // images after rollback, not as an independently editable prompt.
  const digest = marker.format === 'god-thread-v1' && marker.state
    ? renderContinuity(marker.state, { coversUntil: marker.coversUntil, ...(marker.legacyDigest ? { legacyDigest: marker.legacyDigest } : {}) })
    : marker.digest;
  const digestMsg: ChatMessage = {
    role: 'system',
    content: `[compacted history]\nThe first ${marker.coversUntil} messages of this conversation were summarized by compaction to keep the prompt within the model's context window. The complete record remains in the stored session history.\n\n${digest}`,
  };
  return [digestMsg, ...history.slice(marker.coversUntil)];
}

function callDescriptions(messages: ChatMessage[]): Map<string, string> {
  const calls = new Map<string, string>();
  for (const m of messages) {
    if (m.role === 'assistant' && m.tool_calls) {
      for (const c of m.tool_calls) {
        let what = c.function.name;
        try {
          const a = JSON.parse(c.function.arguments) as Record<string, unknown>;
          const p = a?.path ?? a?.file ?? a?.name;
          if (typeof p === 'string' && p) what += ` of ${p}`;
        } catch { /* arguments stay unnamed */ }
        calls.set(c.id, what);
      }
    }
  }
  return calls;
}

/** The protected tail's start index (0.90.0): walk back from the end
 *  accumulating message tokens until the suffix reaches
 *  max(TAIL_MIN_TOKENS, 0.05 × window), with a hard stop at
 *  0.20 × window (a message that would cross the hard stop is left
 *  out) — and never fewer than the last TAIL_FLOOR_MESSAGES messages.
 *  The boundary then backs up to a `user` message so the tail starts
 *  at a clean turn boundary and no tool pairing splits. */
export function tailStart(messages: ChatMessage[], window: number): number {
  const budget = Math.min(Math.max(TAIL_MIN_TOKENS, 0.05 * window), 0.20 * window);
  let idx = Math.max(0, messages.length - TAIL_FLOOR_MESSAGES);
  let tokens = 0;
  for (let i = idx; i < messages.length; i++) tokens += messageTokens(messages[i]);
  while (idx > 0) {
    if (tokens >= budget) break;
    const t = messageTokens(messages[idx - 1]);
    if (tokens + t > budget) break;
    idx -= 1;
    tokens += t;
  }
  while (idx > 0 && messages[idx].role !== 'user') idx -= 1;
  return idx;
}

function stubFor(desc: string, chars: number, tokens: number, callId?: string): string {
  const find = callId ? ` Search thread_search for the tool call ID ${JSON.stringify(callId)}, then read its exact result with thread_read.` : ' Search stored history with thread_search and read the exact original with thread_read.';
  return `[elided by compaction: the result of ${desc} was ${chars} characters (~${tokens} tokens). The full result remains in the stored session history.${find} Do not assume the call is safe to rerun.]`;
}

/** Stage 1 — elision. Tool results outside the protected tail and
 *  over the size cap are replaced, IN THE WIRE COPY ONLY, with a
 *  stub naming the call and its size. The input is never mutated.
 *  With `window` given the tail is token-budgeted (tailStart, 0.90.0);
 *  without it, the legacy last-`tail`-messages boundary. */
export function elideToolResults(
  messages: ChatMessage[],
  opts: { tail?: number; minChars?: number; window?: number } = {},
): { messages: ChatMessage[]; elided: number; freedTokens: number } {
  const tail = opts.tail ?? PROTECTED_TAIL_MESSAGES;
  const minChars = opts.minChars ?? ELISION_MIN_CHARS;
  const boundary = opts.window !== undefined && opts.window > 0 ? tailStart(messages, opts.window) : Math.max(0, messages.length - tail);
  const calls = callDescriptions(messages);
  let elided = 0;
  let freedTokens = 0;
  const out = messages.map((m, i) => {
    if (i >= boundary || m.role !== 'tool' || typeof m.content !== 'string' || m.content.length <= minChars) return m;
    const tokens = estimateTokens(m.content);
    const stub = stubFor(calls.get(m.tool_call_id ?? '') ?? 'a tool call', m.content.length, tokens, m.tool_call_id);
    elided++;
    freedTokens += tokens - estimateTokens(stub);
    return { ...m, content: stub };
  });
  return { messages: out, elided, freedTokens };
}

/** Stage 3 (0.90.0) — the case the protected tail used to make
 *  unrecoverable: still over the trigger after elision and extraction.
 *  Elides the largest remaining tool results INSIDE the tail,
 *  biggest-first, but never the verbatim floor (the last `floor`
 *  messages). Caller passes `stillOver` to stop once the estimate is
 *  under budget again; without it, elides every candidate. */
export function elideLargestInTail(
  messages: ChatMessage[],
  opts: { floor?: number; minChars?: number; stillOver?: (messages: ChatMessage[]) => boolean } = {},
): { messages: ChatMessage[]; elided: number; freedTokens: number } {
  const floor = opts.floor ?? TAIL_FLOOR_MESSAGES;
  const minChars = opts.minChars ?? ELISION_MIN_CHARS;
  const calls = callDescriptions(messages);
  const out = [...messages];
  const limit = Math.max(0, out.length - floor);
  let elided = 0;
  let freedTokens = 0;
  for (;;) {
    if (opts.stillOver && !opts.stillOver(out)) break;
    let best = -1;
    let bestTokens = 0;
    for (let i = 0; i < limit; i++) {
      const m = out[i];
      if (m.role !== 'tool' || typeof m.content !== 'string' || m.content.length <= minChars) continue;
      if (m.content.startsWith('[elided by compaction')) continue;
      const t = estimateTokens(m.content);
      if (t > bestTokens) { bestTokens = t; best = i; }
    }
    if (best < 0) break;
    const m = out[best];
    const stub = stubFor(calls.get(m.tool_call_id ?? '') ?? 'a tool call', m.content.length, bestTokens, m.tool_call_id);
    out[best] = { ...m, content: stub };
    elided++;
    freedTokens += bestTokens - estimateTokens(stub);
  }
  return { messages: out, elided, freedTokens };
}

/** Stage 2 boundary: the index where the protected tail begins. With
 *  `window` the tail is token-budgeted (tailStart); without it the
 *  legacy last-`tail`-messages boundary, backed up to a user message.
 *  Covers [0, k); k = 0 means there is nothing digestible. */
export function digestBoundary(messages: ChatMessage[], tail: number = PROTECTED_TAIL_MESSAGES, window?: number): number {
  if (window !== undefined && window > 0) return tailStart(messages, window);
  let k = Math.max(0, messages.length - tail);
  while (k > 0 && messages[k].role !== 'user') k--;
  return k;
}

/** Split a span on message boundaries at the extraction-chunk budget
 *  (0.102.0): the real extractor sizes its typed envelope in compactor.ts;
 *  this pure helper retains the same message-boundary contract for tests
 *  and sizing probes. A single oversized message is its own chunk. */
export function splitForDigest(messages: ChatMessage[], maxChars: number = DIGEST_CHUNK_CHARS): ChatMessage[][] {
  const chunks: ChatMessage[][] = [];
  let cur: ChatMessage[] = [];
  let curChars = 0;
  for (const m of messages) {
    const size = JSON.stringify(m).length + 2;
    if (cur.length > 0 && curChars + size > maxChars) {
      chunks.push(cur);
      cur = [];
      curChars = 0;
    }
    cur.push(m);
    curChars += size;
  }
  if (cur.length > 0) chunks.push(cur);
  return chunks;
}

/** Cap an extractor message excerpt so one chunk fits: keep the
 *  head and the tail of the excerpt with a seam note. */
export function capExcerpt(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const head = Math.floor(maxChars * 0.4);
  const tail = maxChars - head;
  return `${text.slice(0, head)}\n\n[… ${text.length - maxChars} characters of the middle were omitted from this digest input …]\n\n${text.slice(text.length - tail)}`;
}

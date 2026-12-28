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
// history is never rewritten. Elision rewrites only the wire copy;
// a digest is stored as an overlay marker on the session record and
// the full history remains beneath it, byte for byte.
import { ChatMessage } from './prefix';
import { estimateTokens } from './memory';
import { CompactionMarker } from './sessions';

/** D-C-2: act when the estimated prompt crosses this share of the
 *  configured window. */
export const COMPACTION_TRIGGER_RATIO = 0.85;
/** D-C-3: the most recent messages are never elided or digested —
 *  the working surface of the conversation stays verbatim. */
export const PROTECTED_TAIL_MESSAGES = 20;
/** D-C-4: tool results longer than this (characters) are elidable
 *  once outside the protected tail. */
export const ELISION_MIN_CHARS = 8000;

export const DIGEST_INSTRUCTION =
  'You are compacting the older part of a long conversation so it can continue within the model\'s context window. ' +
  'Summarize the excerpt that follows faithfully: preserve decisions made and their reasons, facts learned, files and artifacts created or changed (with paths), tool results that still matter, open threads, and anything needed to continue the work seamlessly. ' +
  'Write compactly but completely, in the third person. Do not add commentary about the summarization itself.';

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
  const digestMsg: ChatMessage = {
    role: 'system',
    content: `[compacted history]\nThe first ${marker.coversUntil} messages of this conversation were summarized by compaction to keep the prompt within the model's context window. The complete record remains in the stored session history.\n\n${marker.digest}`,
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

/** Stage 1 — elision. Tool results outside the protected tail and
 *  over the size cap are replaced, IN THE WIRE COPY ONLY, with a
 *  stub naming the call and its size. The input is never mutated. */
export function elideToolResults(
  messages: ChatMessage[],
  opts: { tail?: number; minChars?: number } = {},
): { messages: ChatMessage[]; elided: number; freedTokens: number } {
  const tail = opts.tail ?? PROTECTED_TAIL_MESSAGES;
  const minChars = opts.minChars ?? ELISION_MIN_CHARS;
  const boundary = Math.max(0, messages.length - tail);
  const calls = callDescriptions(messages);
  let elided = 0;
  let freedTokens = 0;
  const out = messages.map((m, i) => {
    if (i >= boundary || m.role !== 'tool' || typeof m.content !== 'string' || m.content.length <= minChars) return m;
    const tokens = estimateTokens(m.content);
    const stub = `[elided by compaction: the result of ${calls.get(m.tool_call_id ?? '') ?? 'a tool call'} was ${m.content.length} characters (~${tokens} tokens). The full result remains in the stored session history — re-run the tool or re-read the source if you need it.]`;
    elided++;
    freedTokens += tokens - estimateTokens(stub);
    return { ...m, content: stub };
  });
  return { messages: out, elided, freedTokens };
}

/** Stage 2 boundary: the index where the protected tail begins,
 *  backed up to a user message so the tail starts at a clean turn
 *  boundary and no tool pairing is split. Covers [0, k); k = 0 means
 *  there is nothing digestible. */
export function digestBoundary(messages: ChatMessage[], tail: number = PROTECTED_TAIL_MESSAGES): number {
  let k = Math.max(0, messages.length - tail);
  while (k > 0 && messages[k].role !== 'user') k--;
  return k;
}

/** Serialize a span for the digest call, snapshot-style. */
export function serializeForDigest(messages: ChatMessage[]): string {
  return messages.map((m) => {
    let line = `${m.role.toUpperCase()}: ${m.content}`;
    if (m.tool_calls?.length) line += `\n[tool calls: ${m.tool_calls.map((c) => c.function.name).join(', ')}]`;
    return line;
  }).join('\n\n');
}

/** Cap a digest excerpt so the digest call itself fits: keep the
 *  head and the tail of the excerpt with a seam note. */
export function capExcerpt(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const head = Math.floor(maxChars * 0.4);
  const tail = maxChars - head;
  return `${text.slice(0, head)}\n\n[… ${text.length - maxChars} characters of the middle were omitted from this digest input …]\n\n${text.slice(text.length - tail)}`;
}

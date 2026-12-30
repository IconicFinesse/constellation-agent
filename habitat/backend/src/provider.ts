// Provider layer. The backend holds the key and makes the calls — keys live
// in L1's service corner, are read only by this process, and are never
// logged, never returned by any API, and never present in the sandbox.
//
// Stream discipline (v1's AUD-ENGINE-STALL root cause, carried as code):
// the response reader is released on EVERY exit path (try/finally + cancel),
// and a malformed SSE frame is skipped, never fatal to the call.
//
// Transport hardening (0.88.0): a call is no longer one bare fetch. A
// silent stream is aborted after the stall budget and retried; network
// errors, HTTP 408/425/429/5xx and stalls retry with jittered exponential
// backoff (honouring Retry-After, capped 60 s); other 4xx throw at once
// with the provider's own words. The body carries max_tokens (when
// configured > 0) and temperature (only when set), and
// choices[0].finish_reason is captured into the call facts.
//
// Stall budget + interrupted streams (0.105.0): the budget is adaptive by
// default (deriveStallMs below — 180 s base, context tiers, reasoning-model
// floor). A retryable failure AFTER output reached the client is no longer
// a thrown error: the partial reply is returned marked `incomplete` (half
// received tool calls dropped) and the engine continues it — never a blind
// retry, which would duplicate streamed text.
import * as fs from 'fs';
import * as path from 'path';
import { ModelCallFacts } from './types';
import { CONFIG_DEFAULTS } from './config';
import { AbortError } from './errors';

function keyPath(dataDir: string): string {
  return path.join(dataDir, '.service', 'provider.json');
}

export function isProviderConfigured(dataDir: string): boolean {
  try {
    const raw = JSON.parse(fs.readFileSync(keyPath(dataDir), 'utf8')) as { apiKey?: string };
    return typeof raw.apiKey === 'string' && raw.apiKey.length > 0;
  } catch { return false; }
}

/** Store the provider key (admin action, entered by Brauk himself through
 *  the authenticated API). Written 0600 into the service corner. */
export function storeProviderKey(dataDir: string, apiKey: string): boolean {
  if (typeof apiKey !== 'string' || apiKey.length < 8) return false;
  fs.mkdirSync(path.dirname(keyPath(dataDir)), { recursive: true });
  fs.writeFileSync(keyPath(dataDir), JSON.stringify({ apiKey }), { mode: 0o600 });
  return true;
}

function readKey(dataDir: string): string | null {
  try {
    const raw = JSON.parse(fs.readFileSync(keyPath(dataDir), 'utf8')) as { apiKey?: string };
    return typeof raw.apiKey === 'string' ? raw.apiKey : null;
  } catch { return null; }
}

export interface CallResult {
  content: string;
  facts: ModelCallFacts;
  toolCalls: import('./prefix').ToolCall[];
  /** Reasoning capture (0.94.0): the model's thinking deltas, when the
   *  provider sends them (`delta.reasoning_content` / `delta.reasoning`
   *  / `delta.thinking` — the dialect is sniffed per delta). Absent when
   *  the provider sends no reasoning. */
  reasoning?: string;
  /** 0.105.0: set only when the stream was cut AFTER output had been
   *  delivered (a stall, or a retryable transport failure mid-stream).
   *  `content`/`reasoning` hold what arrived; `toolCalls` is empty — a
   *  half-received call is never trusted or run, its names ride
   *  `droppedTools`; `facts.finishReason` and the usage fields are null
   *  (no finish or usage frame ever arrived). The engine continues it. */
  incomplete?: { reason: 'stall' | 'transport'; droppedTools: string[] };
}

/** The wire shape (0.83.0): what actually goes to the provider. A
 *  stored ChatMessage is text-only; materialization (vision.ts) may
 *  widen a message's content into parts when vision is on — text plus
 *  image_url parts carrying data URIs. ChatMessage stays assignable:
 *  a plain string is a valid wire content. */
export type WirePart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

export interface WireMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | WirePart[];
  tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
  /** Reasoning replay (0.94.0): a stored assistant reasoning trace
   *  echoed back when the replay policy says so. */
  reasoning?: string;
}

type FetchFn = typeof fetch;

// ── Adaptive stall budget (0.105.0) ───────────────────────────────────────
// The flat 60 s silent-stream guard of 0.88.0 killed healthy reasoning calls:
// on 2026-12-29 a ~98k-token turn on hf:Amazon-FMR/Ergo streamed ~76 s, went
// silent, and died at 60 s with no recovery (session s-my9i7vgm-42e6db).
// Hermes on the same provider/model waits far longer — its stream stale
// timeout is an 180 s base scaled by prompt size (240 s over 50k, 300 s over
// 100k) with a 600 s floor for known reasoning models, because "upstream
// proxies idle-kill the stream mid-think" (agent/reasoning_timeouts.py).
// CA derives the same shape here. An explicit providerStallMs > 0 in L1
// config.json is the operator's deadline and wins; 0 (the default) derives
// per call.
export const STALL_BASE_MS = 180_000;
export const STALL_REASONING_FLOOR_MS = 600_000;
export const STALL_CONTEXT_TIERS: ReadonlyArray<{ overTokens: number; ms: number }> = [
  { overTokens: 100_000, ms: 300_000 },
  { overTokens: 50_000, ms: 240_000 },
];

/** Reasoning-model slugs floored to STALL_REASONING_FLOOR_MS — Hermes's
 *  reasoning_timeouts.py 600 s table, plus `ergo` (Synthetic's
 *  hf:Amazon-FMR/Ergo streams reasoning traces; the 2026-12-29 incident's
 *  model). Matched against the lowercased model id after the last '/',
 *  start-anchored with an end-or-separator right anchor, longest slug first. */
export const REASONING_STALL_SLUGS: ReadonlyArray<string> = [
  'deepseek-r1', 'deepseek-reasoner', 'deepseek-flash', 'deepseek-v4-flash',
  'deepseek-v4.1-flash', 'deepseek-v4-pro',
  'o1', 'o3', 'o3-pro', 'o4-mini',
  'nemotron-3-ultra', 'nemotron-3-super', 'minimax-m2', 'qwen3',
  'claude-opus-4', 'claude-opus-5', 'claude-fable', 'claude-mythos',
  'gemini-4', 'grok-4.20-reasoning', 'grok-4.5', 'grok-4.6',
  'ergo',
];

const _reasoningSlugMatchers = [...REASONING_STALL_SLUGS]
  .sort((a, b) => b.length - a.length)
  .map((slug) => new RegExp('^' + slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:$|[-._:])'));

/** The reasoning stall floor for `model`, or null when the slug is not a
 *  known reasoning model. */
export function reasoningStallFloorMs(model: string): number | null {
  const name = model.trim().toLowerCase().split('/').pop() ?? '';
  for (const pattern of _reasoningSlugMatchers) if (pattern.test(name)) return STALL_REASONING_FLOOR_MS;
  return null;
}

/** Derived stall budget for one call: the context tier over the 180 s base,
 *  floored at 600 s for reasoning models. */
export function deriveStallMs(model: string, promptTokensEstimate: number): number {
  let ms = STALL_BASE_MS;
  for (const tier of STALL_CONTEXT_TIERS) {
    if (promptTokensEstimate > tier.overTokens) { ms = Math.max(ms, tier.ms); break; }
  }
  const floor = reasoningStallFloorMs(model);
  return floor === null ? ms : Math.max(ms, floor);
}

/** chars/4 estimate of a wire message list — only the fallback when a caller
 *  passes no promptTokensEstimate (the engine passes its calibrated figure). */
function estimateMessagesTokens(messages: WireMessage[]): number {
  let chars = 0;
  for (const m of messages) {
    chars += typeof m.content === 'string' ? m.content.length : JSON.stringify(m.content).length;
    if (m.tool_calls) chars += JSON.stringify(m.tool_calls).length;
    if (m.reasoning) chars += m.reasoning.length;
  }
  return Math.floor(chars / 4);
}

/** Thrown when a stream sends nothing for `stallMs` — retryable. */
export class ProviderStallError extends Error {
  constructor(stallMs: number) {
    super(`provider stream stalled after ${Math.round(stallMs / 100) / 10} s`);
    this.name = 'ProviderStallError';
  }
}

/** Non-2xx response — carries the status (retry class) and Retry-After. */
class ProviderHttpError extends Error {
  readonly status: number;
  readonly retryAfterMs: number | null;
  constructor(message: string, status: number, retryAfterMs: number | null) {
    super(message);
    this.name = 'ProviderHttpError';
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

export interface StreamChatOpts {
  url: string;
  model: string;
  messages: WireMessage[];
  dataDir: string;
  signal?: AbortSignal;
  onDelta?: (text: string) => void;
  /** 0.94.0: reasoning/thinking deltas, streamed beside the answer. */
  onReasoning?: (text: string) => void;
  tools?: unknown[];
  /** 0.88.0 transport knobs — each defaults to its CONFIG_DEFAULTS value. */
  maxOutputTokens?: number;
  temperature?: number | null;
  /** Explicit stall deadline (ms). 0 / absent (0.105.0) = derive per call
   *  (deriveStallMs: 180 s base, context tiers, reasoning floor). */
  stallMs?: number;
  maxAttempts?: number;
  retryBaseMs?: number;
  retryMaxMs?: number;
  /** 0.105.0: the caller's prompt-size estimate in tokens (the engine's
   *  calibrated compaction estimate). Absent → chars/4 over `messages`. */
  promptTokensEstimate?: number;
}

/** Retry-After as milliseconds: seconds (possibly fractional) or an HTTP
 *  date; capped at 60 s. Null when absent or unparseable. */
function parseRetryAfter(header: string | null): number | null {
  if (!header) return null;
  const secs = Number(header.trim());
  if (Number.isFinite(secs) && secs >= 0) return Math.min(60_000, Math.round(secs * 1000));
  const at = Date.parse(header);
  if (Number.isFinite(at)) return Math.min(60_000, Math.max(0, at - Date.now()));
  return null;
}

/** What a retry can fix: network failures (TypeError: fetch failed),
 *  HTTP 408/425/429/5xx, a stalled stream. An abort is never retried. */
function isRetryable(err: unknown): boolean {
  if (err instanceof ProviderStallError) return true;
  if (err instanceof ProviderHttpError) return err.status === 408 || err.status === 425 || err.status === 429 || err.status >= 500;
  if (err instanceof TypeError) return true;
  return false;
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new AbortError('call aborted')); return; }
    if (ms <= 0) { resolve(); return; }
    const onAbort = () => { clearTimeout(timer); reject(new AbortError('call aborted')); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** One streaming chat-completions call with retries (0.88.0). Measures the
 *  TTFT split inside the one parser everything funnels through (bundle 1's
 *  instrumentation spec). */
export async function streamChat(
  opts: StreamChatOpts,
  fetchFn: FetchFn = fetch,
): Promise<CallResult> {
  const key = readKey(opts.dataDir);
  if (!key) throw new Error('provider not configured');
  if (opts.signal?.aborted) throw new AbortError('call aborted'); // already-aborted signals never fire the event again — check upfront (gauntlet G3 catch)
  const host = new URL(opts.url).host;
  const stallMs = opts.stallMs !== undefined && opts.stallMs > 0
    ? opts.stallMs
    : deriveStallMs(opts.model, opts.promptTokensEstimate ?? estimateMessagesTokens(opts.messages));
  const maxAttempts = Math.max(1, opts.maxAttempts ?? CONFIG_DEFAULTS.providerMaxAttempts);
  const retryBaseMs = opts.retryBaseMs ?? CONFIG_DEFAULTS.providerRetryBaseMs;
  const retryMaxMs = opts.retryMaxMs ?? CONFIG_DEFAULTS.providerRetryMaxMs;
  const maxOutputTokens = opts.maxOutputTokens ?? CONFIG_DEFAULTS.maxOutputTokens;
  const temperature = opts.temperature === undefined ? CONFIG_DEFAULTS.temperature : opts.temperature;

  const body = JSON.stringify({
    model: opts.model,
    messages: opts.messages,
    stream: true,
    stream_options: { include_usage: true },
    ...(opts.tools && opts.tools.length > 0 ? { tools: opts.tools } : {}),
    ...(maxOutputTokens > 0 ? { max_tokens: maxOutputTokens } : {}),
    ...(temperature !== null ? { temperature } : {}),
  });

  let attempts = 0;

  for (;;) {
    attempts += 1;
    try {
      return await attemptOnce();
    } catch (err) {
      // 0.105.0: a retryable failure AFTER deltas were streamed never reaches
      // here — attemptOnce returns the partial reply marked `incomplete`
      // instead (a blind retry would duplicate text; the engine continues it).
      if (!isRetryable(err) || attempts >= maxAttempts) throw err;
      const backoff = Math.min(retryMaxMs, retryBaseMs * 2 ** (attempts - 1)) * (0.5 + Math.random());
      const waitMs = err instanceof ProviderHttpError && err.retryAfterMs !== null ? err.retryAfterMs : backoff;
      await sleepAbortable(waitMs, opts.signal);
    }
  }

  async function attemptOnce(): Promise<CallResult> {
    const started = Date.now();
    let firstByteAt: number | null = null;
    let firstTokenAt: number | null = null;
    let httpStatus: number | null = null;
    // Internal controller: the stall timer and the caller's signal both land here.
    const controller = new AbortController();
    const onCallerAbort = () => controller.abort();
    opts.signal?.addEventListener('abort', onCallerAbort, { once: true });
    try {
      const res = await fetchFn(opts.url, {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body,
      });
      httpStatus = res.status;
      if (!res.ok || !res.body) {
        // A non-SSE error body is surfaced as a clean error, never dumped as
        // content (v1's raw-524-page-in-chat defect, designed out). Since
        // 0.86.0 the body rides the ERROR (truncated): a bare "HTTP 400"
        // hid a context-length rejection behind a mystery for a night —
        // the provider's own words belong in the record.
        let detail = '';
        try { detail = (await res.text()).replace(/\s+/g, ' ').trim().slice(0, 500); } catch { /* body unreadable */ }
        const message = detail ? `provider returned HTTP ${res.status}: ${detail}` : `provider returned HTTP ${res.status}`;
        let retryAfter: string | null = null;
        try { retryAfter = res.headers?.get('retry-after') ?? null; } catch { /* no headers */ }
        throw new ProviderHttpError(message, res.status, parseRetryAfter(retryAfter));
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let content = '';
      let reasoningText = '';
      interface Usage { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } }
      let usage: Usage | null = null;
      let finishReason: string | null = null;
      const toolAcc = new Map<number, { id: string; name: string; args: string }>();
      // Any delta already handed to the client this attempt — a retry would
      // duplicate it, so a retryable failure from here on returns the partial.
      let streamed = false;
      // 0.100.1: hold the abort handler so the settle releases it — one
      // listener per call on the shared turn signal leaked until the turn
      // ended (MaxListenersExceededWarning after 10 iterations).
      let abortReject: (() => void) | null = null;
      const aborted = opts.signal
        ? new Promise<never>((_, reject) => {
            if (opts.signal!.aborted) reject(new AbortError('call aborted'));
            else {
              abortReject = () => reject(new AbortError('call aborted'));
              opts.signal!.addEventListener('abort', abortReject, { once: true });
            }
          })
        : null;
      try {
        for (;;) {
          let stallTimer: ReturnType<typeof setTimeout> | undefined;
          const stall = new Promise<never>((_, reject) => {
            stallTimer = setTimeout(() => {
              reject(new ProviderStallError(stallMs));
              controller.abort();
            }, stallMs);
          });
          let chunk: Awaited<ReturnType<typeof reader.read>>;
          try {
            chunk = aborted ? await Promise.race([reader.read(), aborted, stall]) : await Promise.race([reader.read(), stall]);
          } finally {
            clearTimeout(stallTimer);
          }
          const { done, value } = chunk;
          if (done) break;
          if (firstByteAt === null) firstByteAt = Date.now();
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split('\n\n');
          buffer = frames.pop() ?? '';
          for (const frame of frames) {
            for (const line of frame.split('\n')) {
              const t = line.trim();
              if (!t.startsWith('data:')) continue;
              const data = t.slice(5).trim();
              if (data === '[DONE]') continue;
              let parsed: { choices?: { delta?: { content?: string; reasoning_content?: string; reasoning?: string; thinking?: string; tool_calls?: { index: number; id?: string; function?: { name?: string; arguments?: string } }[] }; finish_reason?: string | null }[]; usage?: Usage };
              try { parsed = JSON.parse(data); } catch { continue; /* malformed frame: skip, never fatal */ }
              const choice = parsed.choices?.[0];
              const delta = choice?.delta?.content;
              if (typeof delta === 'string' && delta.length > 0) {
                if (firstTokenAt === null) firstTokenAt = Date.now();
                streamed = true;
                content += delta;
                if (opts.onDelta) opts.onDelta(delta);
              }
              // Reasoning capture (0.94.0): Synthetic's DeepSeek dialect sends
              // `delta.reasoning`; DeepSeek proper sends `reasoning_content`;
              // some send `thinking`. All three are read, never dropped.
              const rawDelta = choice?.delta;
              const rDelta = typeof rawDelta?.reasoning_content === 'string' && rawDelta.reasoning_content.length > 0
                ? rawDelta.reasoning_content
                : typeof rawDelta?.reasoning === 'string' && rawDelta.reasoning.length > 0
                  ? rawDelta.reasoning
                  : typeof rawDelta?.thinking === 'string' && rawDelta.thinking.length > 0
                    ? rawDelta.thinking
                    : '';
              if (rDelta) {
                if (firstTokenAt === null) firstTokenAt = Date.now();
                streamed = true; // shown live — a retry would duplicate the trace
                reasoningText += rDelta;
                if (opts.onReasoning) opts.onReasoning(rDelta);
              }
              for (const tc of choice?.delta?.tool_calls ?? []) {
                const acc = toolAcc.get(tc.index) ?? { id: '', name: '', args: '' };
                if (tc.id) acc.id = tc.id;
                if (tc.function?.name) acc.name = tc.function.name;
                if (tc.function?.arguments) acc.args += tc.function.arguments;
                toolAcc.set(tc.index, acc);
              }
              if (typeof choice?.finish_reason === 'string' && choice.finish_reason.length > 0) finishReason = choice.finish_reason;
              if (parsed.usage) usage = parsed.usage;
            }
          }
        }
      } catch (err) {
        // 0.105.0: a retryable failure after output reached the client is not
        // a thrown error. The partial reply is returned marked `incomplete`
        // — half-received tool calls are dropped, usage/finish are honest
        // nulls — and the engine keeps it, nudges and continues. A caller
        // abort (not retryable) and any non-retryable fault still surface.
        if (streamed && isRetryable(err)) {
          const endedAt = Date.now();
          const droppedTools = [...toolAcc.values()].map((t) => t.name).filter((n) => n.length > 0);
          return {
            content,
            ...(reasoningText ? { reasoning: reasoningText } : {}),
            toolCalls: [],
            incomplete: { reason: err instanceof ProviderStallError ? 'stall' : 'transport', droppedTools },
            facts: {
              ttftMs: firstTokenAt !== null ? firstTokenAt - started : null,
              generationMs: firstTokenAt !== null ? endedAt - firstTokenAt : null,
              promptTokens: null,
              cachedTokens: null,
              completionTokens: null,
              providerHost: host,
              httpStatus,
              finishReason: null,
              attempts,
            },
          };
        }
        throw err;
      } finally {
        if (abortReject) opts.signal?.removeEventListener('abort', abortReject);
        // THE v1 fix, verbatim in spirit: release the reader on every exit path.
        try { await reader.cancel(); } catch { /* already closed */ }
      }
      const ended = Date.now();
      return {
        content,
        ...(reasoningText ? { reasoning: reasoningText } : {}),
        toolCalls: [...toolAcc.values()].filter((t) => t.name.length > 0).map((t) => ({ id: t.id || `call-${t.name}`, name: t.name, arguments: t.args })),
        facts: {
          ttftMs: firstTokenAt !== null ? firstTokenAt - started : null,
          generationMs: firstTokenAt !== null ? ended - firstTokenAt : null,
          promptTokens: usage?.prompt_tokens ?? null,
          cachedTokens: usage?.prompt_tokens_details?.cached_tokens ?? null,
          completionTokens: usage?.completion_tokens ?? null,
          providerHost: host,
          httpStatus,
          finishReason,
          attempts,
        },
      };
    } finally {
      opts.signal?.removeEventListener('abort', onCallerAbort);
    }
  }
}

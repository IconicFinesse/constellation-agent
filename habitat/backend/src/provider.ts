// Provider layer. The backend holds the key and makes the calls — keys live
// in L1's service corner, are read only by this process, and are never
// logged, never returned by any API, and never present in the sandbox.
//
// Stream discipline (v1's AUD-ENGINE-STALL root cause, carried as code):
// the response reader is released on EVERY exit path (try/finally + cancel),
// and a malformed SSE frame is skipped, never fatal to the call.
import * as fs from 'fs';
import * as path from 'path';
import { ModelCallFacts } from './types';
import { ChatMessage } from './prefix';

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
}

type FetchFn = typeof fetch;

/** One streaming chat-completions call. Measures the TTFT split inside the
 *  one parser everything funnels through (bundle 1's instrumentation spec). */
export async function streamChat(
  opts: { url: string; model: string; messages: ChatMessage[]; dataDir: string; signal?: AbortSignal; onDelta?: (text: string) => void; tools?: unknown[] },
  fetchFn: FetchFn = fetch,
): Promise<CallResult> {
  const key = readKey(opts.dataDir);
  if (!key) throw new Error('provider not configured');
  if (opts.signal?.aborted) throw new Error('call aborted'); // already-aborted signals never fire the event again — check upfront (gauntlet G3 catch)
  const host = new URL(opts.url).host;
  const started = Date.now();
  let firstByteAt: number | null = null;
  let firstTokenAt: number | null = null;
  let httpStatus: number | null = null;

  const res = await fetchFn(opts.url, {
    method: 'POST',
    signal: opts.signal,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model: opts.model,
      messages: opts.messages,
      stream: true,
      stream_options: { include_usage: true },
      ...(opts.tools && opts.tools.length > 0 ? { tools: opts.tools } : {}),
    }),
  });
  httpStatus = res.status;
  if (!res.ok || !res.body) {
    // A non-SSE error body is surfaced as a clean error, never dumped as
    // content (v1's raw-524-page-in-chat defect, designed out).
    throw new Error(`provider returned HTTP ${res.status}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let content = '';
  interface Usage { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } }
  let usage: Usage | null = null;
  const toolAcc = new Map<number, { id: string; name: string; args: string }>();
  const aborted = opts.signal
    ? new Promise<never>((_, reject) => {
        if (opts.signal!.aborted) reject(new Error('call aborted'));
        else opts.signal!.addEventListener('abort', () => reject(new Error('call aborted')), { once: true });
      })
    : null;
  try {
    for (;;) {
      const { done, value } = aborted ? await Promise.race([reader.read(), aborted]) : await reader.read();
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
          let parsed: { choices?: { delta?: { content?: string; tool_calls?: { index: number; id?: string; function?: { name?: string; arguments?: string } }[] } }[]; usage?: Usage };
          try { parsed = JSON.parse(data); } catch { continue; /* malformed frame: skip, never fatal */ }
          const delta = parsed.choices?.[0]?.delta?.content;
          if (typeof delta === 'string' && delta.length > 0) {
            if (firstTokenAt === null) firstTokenAt = Date.now();
            content += delta;
            if (opts.onDelta) opts.onDelta(delta);
          }
          for (const tc of parsed.choices?.[0]?.delta?.tool_calls ?? []) {
            const acc = toolAcc.get(tc.index) ?? { id: '', name: '', args: '' };
            if (tc.id) acc.id = tc.id;
            if (tc.function?.name) acc.name = tc.function.name;
            if (tc.function?.arguments) acc.args += tc.function.arguments;
            toolAcc.set(tc.index, acc);
          }
          if (parsed.usage) usage = parsed.usage;
        }
      }
    }
  } finally {
    // THE v1 fix, verbatim in spirit: release the reader on every exit path.
    try { await reader.cancel(); } catch { /* already closed */ }
  }
  const ended = Date.now();
  return {
    content,
    toolCalls: [...toolAcc.values()].filter((t) => t.name.length > 0).map((t) => ({ id: t.id || `call-${t.name}`, name: t.name, arguments: t.args })),
    facts: {
      ttftMs: firstTokenAt !== null ? firstTokenAt - started : null,
      generationMs: firstTokenAt !== null ? ended - firstTokenAt : null,
      promptTokens: usage?.prompt_tokens ?? null,
      cachedTokens: usage?.prompt_tokens_details?.cached_tokens ?? null,
      completionTokens: usage?.completion_tokens ?? null,
      providerHost: host,
      httpStatus,
    },
  };
}

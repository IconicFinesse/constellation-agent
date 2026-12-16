// Chat streaming over the backend's SSE event feed.
// The stream is a PREVIEW: deltas paint the live bubble, and when the turn
// ends the caller re-renders from the session record (settled state wins).
import { getToken } from './api.js';

export interface ChatEvent { type: string; [k: string]: unknown }

export interface ChatHandlers {
  onEvent: (evt: ChatEvent) => void;
  onError: (message: string) => void;
}

/** Parse one SSE chunk buffer into complete events; returns the remainder. Pure — unit-smoked in tests. */
export function parseSse(buffer: string, emit: (evt: ChatEvent) => void): string {
  let rest = buffer;
  for (;;) {
    const idx = rest.indexOf('\n\n');
    if (idx === -1) return rest;
    const raw = rest.slice(0, idx);
    rest = rest.slice(idx + 2);
    const line = raw.split('\n').find((l) => l.startsWith('data: '));
    if (!line) continue;
    try { emit(JSON.parse(line.slice(6)) as ChatEvent); } catch { /* malformed frame: skip, never fatal */ }
  }
}

export async function streamChat(message: string, sessionId: string | null, handlers: ChatHandlers, signal: AbortSignal): Promise<void> {
  let res: Response;
  try {
    res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getToken() ?? ''}` },
      body: JSON.stringify(sessionId ? { message, sessionId } : { message }),
      signal,
    });
  } catch (e) {
    if ((e as Error).name === 'AbortError') return; // user pressed stop — the disconnect IS the stop signal
    handlers.onError('Could not reach the engine.');
    return;
  }
  if (!res.ok || !res.body) {
    handlers.onError(`The engine answered HTTP ${res.status}.`);
    return;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      buffer = parseSse(buffer, handlers.onEvent);
    }
  } catch (e) {
    if ((e as Error).name !== 'AbortError') handlers.onError('The stream broke mid-turn.');
  } finally {
    try { reader.releaseLock(); } catch { /* already released */ }
  }
}

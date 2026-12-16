// Window API client. The window holds NO truth: every function here reads
// the backend's records. The only local state is the auth token (a key to
// the records, not a record itself) and ephemeral UI choices.
const TOKEN_KEY = 'ca2-token';

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}
export function setToken(t: string | null): void {
  if (t) localStorage.setItem(TOKEN_KEY, t);
  else localStorage.removeItem(TOKEN_KEY);
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = { ...(init.headers as Record<string, string> | undefined) };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (init.body) headers['Content-Type'] = 'application/json';
  const res = await fetch(path, { ...init, headers });
  if (!res.ok) throw new Error(`${path} -> HTTP ${res.status}`);
  return (await res.json()) as T;
}

export interface Health { ok: boolean; authConfigured: boolean; phase: number; step: number; image: string }
export interface SessionSummary { id: string }
export interface ChatMsg { role: string; content: string; tool_call_id?: string; tool_calls?: { function: { name: string } }[] }
export interface Session { id: string; createdTs: number; history: ChatMsg[] }

export interface HoldItem { callId: string; name: string; args: Record<string, unknown>; sessionId: string; sinceTs: number }
export const listHolds = () => api<{ holds: HoldItem[] }>('/api/holds');
export const decideHold = (callId: string, decision: 'approved' | 'denied') =>
  // The API contract is { approved: boolean } (Phase 1). The Step 4 battery
  // caught this call site sending a different shape that the server read
  // as a denial — fixed here, and the server now 400s malformed bodies.
  api<{ ok: boolean }>(`/api/holds/${encodeURIComponent(callId)}/decide`, { method: 'POST', body: JSON.stringify({ approved: decision === 'approved' }) });

export interface ProviderStatus { configured: boolean; host: string; model: string }
export const getProvider = () => api<ProviderStatus>('/api/admin/provider');
export const setProviderKey = (apiKey: string) => api<{ ok: boolean }>('/api/admin/provider-key', { method: 'POST', body: JSON.stringify({ apiKey }) });
export interface CallFacts { ttftMs: number | null; generationMs: number | null; promptTokens: number | null; cachedTokens: number | null; completionTokens: number | null; providerHost: string; httpStatus: number }
export const testCall = (prompt: string) => api<{ ok: boolean; content: string; facts: CallFacts; prefixDigest: string }>('/api/test/call', { method: 'POST', body: JSON.stringify({ prompt }) });

export interface TrailStep { kind: string; ts: number; tool?: string; status?: string; durationMs?: number; sandboxTaskId?: string | null; sandboxExitCode?: number | null; call?: CallFacts }
export interface TrailRecord { turnId: string; sessionId: string; state: string; startedTs: number; endedTs: number | null; outcome: string | null; model: string; iterations: number; prefixDigest: string; steps: TrailStep[] }
export const getTrail = (limit: number) => api<{ records: TrailRecord[] }>(`/api/trail?limit=${limit}`);

export const getHealth = () => api<Health>('/health');
export const listSessions = () => api<{ sessions: string[] }>('/api/sessions');
export const getSession = (id: string) => api<{ session: Session }>(`/api/sessions/${encodeURIComponent(id)}`);

export async function setup(password: string): Promise<void> {
  const r = await api<{ token: string }>('/api/auth/setup', { method: 'POST', body: JSON.stringify({ password }) });
  setToken(r.token);
}
export async function login(password: string): Promise<void> {
  const r = await api<{ token: string }>('/api/auth/login', { method: 'POST', body: JSON.stringify({ password }) });
  setToken(r.token);
}

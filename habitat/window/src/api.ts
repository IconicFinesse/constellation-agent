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

export interface Health { ok: boolean; authConfigured: boolean; phase: number; phaseLabel?: string; step: number; image: string }

export interface ModuleContribution { seam: string; path: string }
export interface SettingsPaneContribution {
  id: string; title: string; description: string; icon: string; order: number; view: string; store: string | null;
  category: string; keywords: string[];
}
export interface ModuleShell {
  version: 1; application: boolean; launcher: boolean; settings: SettingsPaneContribution[];
  commands: {
    id: string; title: string; description: string; icon: string; category: string; order: number;
    shortcut: string; keywords: string[]; visible: boolean; enabled: boolean;
    action: { kind: 'route' | 'system' | 'event'; route?: string; system?: string; event?: string };
  }[];
  menus: { id: string; title: string; order: number; commands: string[] }[];
  status: { id: string; title: string; description: string; icon: string; order: number; visible: boolean; command: string | null }[];
  context: { id: string; title: string; description: string; commands: string[] }[];
}
export interface WidgetConfigField {
  key: string; label: string; type: 'text' | 'textarea' | 'toggle' | 'select' | 'number';
  default?: string | number | boolean; options?: string[]; placeholder?: string; description?: string;
}
export interface WidgetInfo {
  id: string; title: string; description: string; icon: string; spans: number[];
  multiple: boolean; config: WidgetConfigField[]; companion: boolean;
}
export interface ModuleInfo {
  id: string; author: string; name: string; title: string; description: string; icon: string; color: string;
  layers: string[]; forkedFrom: string | null; status: string; loadError: string | null; warnings: string[];
  tools: { name: string; gate: string; reach: string; handled: boolean }[];
  widgets: WidgetInfo[];
  instances?: 'multi' | 'singleton';
  hooks: string[]; surfaces: string[]; seams: string[];
  hasView: boolean; citizenView: string | null; hasServer: boolean; hasStore: boolean; storeFile: string | null;
  shell: ModuleShell;
  contributions: ModuleContribution[];
}
export const moduleRoute = (author: string, name: string) =>
  `#/m/${encodeURIComponent(author)}/${encodeURIComponent(name)}`;
export const getModules = () => api<{ modules: ModuleInfo[] }>('/api/modules');
export const rescanModules = () => api<{ modules: ModuleInfo[] }>('/api/admin/modules/rescan', { method: 'POST' });

/** Fetch a module file's text (view fragments, styles) with the auth token. */
export async function moduleFileText(author: string, name: string, rel: string): Promise<string> {
  const token = getToken();
  const res = await fetch(`/api/modules/${encodeURIComponent(author)}/${encodeURIComponent(name)}/file/${rel.split('/').map(encodeURIComponent).join('/')}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) throw new Error(`module file ${rel} -> HTTP ${res.status}`);
  return res.text();
}
/* Compiled module URLs carry the running build's version as a cache
 * buster: a deploy changes the URL, so a browser can never execute a
 * previous build's module graph from its cache (the staleness family
 * behind the 0.44.1 catch and the parity campaign's dead-dock rounds).
 * The version is learned from /health at shell render and persisted
 * so even the first navigation of the next boot is busted. */
let buildVersion = '';
try { buildVersion = localStorage.getItem('ca2-build') ?? ''; } catch { /* private mode */ }
export const setBuildVersion = (v: string): void => {
  if (!v || v === buildVersion) return;
  buildVersion = v;
  try { localStorage.setItem('ca2-build', v); } catch { /* private mode */ }
};
/* A per-boot nonce rides alongside the version: every fresh document
 * gets module URLs no cache has ever seen, so a stale module graph
 * cannot be served from any cache layer, however it is configured. */
const bootNonce = Math.random().toString(36).slice(2, 10);
export const compiledModuleUrl = (author: string, name: string, file: string) =>
  `/api/modules/${encodeURIComponent(author)}/${encodeURIComponent(name)}/compiled/${encodeURIComponent(file)}?b=${bootNonce}${buildVersion ? `&v=${encodeURIComponent(buildVersion)}` : ''}`;


export const getHealth = () => api<Health>('/health');
export const listSessions = () => api<{ sessions: string[] }>('/api/sessions');
export const listHolds = () => api<{ holds: unknown[] }>('/api/holds');
export const getProfile = () => api<{ profile: { displayName?: string; about?: string } }>('/api/profile');

export async function setup(password: string): Promise<void> {
  const r = await api<{ token: string }>('/api/auth/setup', { method: 'POST', body: JSON.stringify({ password }) });
  setToken(r.token);
}
export async function login(password: string): Promise<void> {
  const r = await api<{ token: string }>('/api/auth/login', { method: 'POST', body: JSON.stringify({ password }) });
  setToken(r.token);
}

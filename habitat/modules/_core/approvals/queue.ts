import type { ModuleHostApi } from 'ca:host';

// Shared queue rendering for the approvals module's two surfaces (the
// full view and the dashboard panel). One implementation, both mounts —
// the queue is one record, read the same way everywhere.

export interface HoldItem { callId: string; name: string; args: Record<string, unknown>; sessionId: string; sinceTs: number }

export function el(tag: string, cls: string, text?: string): HTMLElement {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export function fmtWait(sinceTs: number): string {
  const s = Math.max(0, Math.floor((Date.now() - sinceTs) / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

export function argsSummary(h: HoldItem): string {
  if (typeof h.args.path === 'string') return h.args.path;
  const keys = Object.keys(h.args);
  return keys.length ? keys.map((k) => `${k}: ${String(h.args[k]).slice(0, 40)}`).join(' · ') : '(no arguments)';
}

export function holdCard(host: ModuleHostApi, h: HoldItem, onDecided: () => void): HTMLElement {
  const card = el('div', 'hold-card');
  card.appendChild(el('div', 'hold-name', `⏸ ${h.name}`));
  card.appendChild(el('div', 'hold-meta', argsSummary(h)));
  card.appendChild(el('div', 'hold-meta', `session ${h.sessionId} · waiting ${fmtWait(h.sinceTs)}`));
  const row = el('div', 'hold-actions');
  const approve = el('button', 'primary', 'Approve') as HTMLButtonElement;
  const deny = el('button', 'danger', 'Deny') as HTMLButtonElement;
  const act = async (approved: boolean) => {
    approve.disabled = true; deny.disabled = true;
    try { await host.api.post(`/api/holds/${encodeURIComponent(h.callId)}/decide`, { approved }); } catch { /* refresh shows the truth */ }
    onDecided();
  };
  approve.addEventListener('click', () => void act(true));
  deny.addEventListener('click', () => void act(false));
  row.append(approve, deny);
  card.appendChild(row);
  return card;
}

export async function fetchHolds(host: ModuleHostApi): Promise<HoldItem[]> {
  const { holds } = await host.api.get<{ holds: HoldItem[] }>('/api/holds');
  return holds;
}

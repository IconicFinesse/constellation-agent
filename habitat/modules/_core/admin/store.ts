import type { ModuleHostApi, ModuleStore } from 'ca:host';

// The admin store. Every section renders from the backend's records via
// the brokered API, and every record string lands through textContent —
// this surface exists for troubleshooting, so it must never become an
// injection path from the very content it inspects.

type El = HTMLElement;

function h(tag: string, cls: string, text?: string): El {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
function row(k: string, v: string, vCls = 'admin-v'): El {
  const r = h('div', 'admin-row');
  r.append(h('span', 'admin-k', k), h('span', vCls, v));
  return r;
}
function fmtTs(ts: number): string {
  return new Date(ts).toLocaleString();
}

interface Health { ok: boolean; image: string; phase: number; phaseLabel?: string; step: number; authConfigured: boolean }
interface Provider { configured: boolean; host: string; model: string }
interface ModInfo { id: string; title: string; status: string; loadError: string | null; warnings: string[]; tools: { name: string; handled: boolean }[]; hooks: string[] }
interface ChatMsg { role: string; content: string; tool_calls?: { function: { name: string } }[] }
interface TrailRecord { turnId: string; sessionId: string; state: string; startedTs: number; outcome: string | null; model: string; iterations: number; prefixDigest: string; steps: { kind: string; tool?: string; status?: string; module?: string; hook?: string }[] }

const TABS = ['Status', 'Sessions', 'Modules', 'Trail'] as const;
type Tab = (typeof TABS)[number];

export function createStore(host: ModuleHostApi): ModuleStore {
  let body: El | null = null;
  let tabsEl: El | null = null;
  let current: Tab = 'Status';

  function show(tab: Tab): void {
    current = tab;
    if (tabsEl) for (const b of [...tabsEl.children]) b.classList.toggle('active', b.textContent === tab);
    if (!body) return;
    body.innerHTML = '';
    if (tab === 'Status') void renderStatus(body);
    if (tab === 'Sessions') void renderSessions(body);
    if (tab === 'Modules') void renderModules(body);
    if (tab === 'Trail') void renderTrail(body);
  }

  async function renderStatus(el: El): Promise<void> {
    el.appendChild(h('p', 'muted', 'Loading status…'));
    try {
      const health = await host.api.get<Health>('/health');
      const provider = await host.api.get<Provider>('/api/admin/provider');
      const modules = await host.api.modules();
      el.innerHTML = '';
      el.append(
        row('engine', health.image),
        row('phase', `${health.phaseLabel ?? health.phase} — step ${health.step}`),
        row('auth', health.authConfigured ? 'configured' : 'not configured'),
        row('provider', provider.configured ? `${provider.host}` : 'no key set', provider.configured ? 'admin-v admin-ok' : 'admin-v admin-err'),
        row('model', provider.model || '—'),
        row('modules', `${modules.filter((m) => m.status === 'loaded').length} loaded, ${modules.filter((m) => m.status !== 'loaded').length} not loaded`),
      );
    } catch (err) {
      el.innerHTML = '';
      el.appendChild(h('p', 'admin-err', `Status failed: ${err instanceof Error ? err.message : 'unknown'}`));
    }
  }

  async function renderSessions(el: El): Promise<void> {
    el.appendChild(h('p', 'muted', 'The dedicated chat-sessions inspector — pick a session to read its turns and its trail.'));
    const listBox = h('div', '');
    const detail = h('div', '');
    el.append(listBox, detail);
    try {
      const { sessions } = await host.api.get<{ sessions: string[] }>('/api/sessions');
      if (!sessions.length) listBox.appendChild(h('p', 'muted', 'No sessions yet.'));
      for (const id of sessions) {
        const r = h('div', 'admin-row clickable');
        r.append(h('span', 'admin-v', id));
        r.addEventListener('click', () => void inspectSession(detail, id));
        listBox.appendChild(r);
      }
    } catch (err) {
      listBox.appendChild(h('p', 'admin-err', `Sessions failed: ${err instanceof Error ? err.message : 'unknown'}`));
    }
  }

  async function inspectSession(el: El, id: string): Promise<void> {
    el.innerHTML = '';
    el.appendChild(h('h3', '', `Session ${id}`));
    el.appendChild(h('p', 'muted', 'Loading…'));
    try {
      const { session } = await host.api.get<{ session: { id: string; createdTs: number; history: ChatMsg[] } }>(`/api/sessions/${encodeURIComponent(id)}`);
      const { records } = await host.api.get<{ records: TrailRecord[] }>('/api/trail?limit=200');
      const mine = records.filter((r) => r.sessionId === id);
      el.innerHTML = '';
      el.appendChild(h('h3', '', `Session ${id}`));
      el.appendChild(row('created', fmtTs(session.createdTs)));
      el.appendChild(row('messages', String(session.history.length)));
      el.appendChild(row('trail turns', `${mine.length} in the recent 200 records`));
      el.appendChild(h('h3', '', 'History'));
      for (const m of session.history) {
        const box = h('div', `admin-msg role-${m.role}`);
        box.appendChild(h('div', 'admin-role', m.role));
        const text = m.content || (m.tool_calls ? m.tool_calls.map((c) => `→ ${c.function.name}`).join(', ') : '');
        box.appendChild(h('div', 'admin-text', text.slice(0, 2000)));
        el.appendChild(box);
      }
      if (mine.length) {
        el.appendChild(h('h3', '', 'Trail for this session'));
        for (const r of mine) el.appendChild(trailRow(r));
      }
    } catch (err) {
      el.appendChild(h('p', 'admin-err', `Inspect failed: ${err instanceof Error ? err.message : 'unknown'}`));
    }
  }

  function trailRow(r: TrailRecord): El {
    const box = h('div', 'admin-row');
    const steps = r.steps.map((s) => (s.kind === 'hook' ? `hook ${s.module}:${s.hook} ${s.status ?? ''}` : `${s.kind}${s.tool ? ` ${s.tool}` : ''} ${s.status ?? ''}`)).join(' · ');
    box.append(
      h('span', 'admin-k', fmtTs(r.startedTs)),
      h('span', 'admin-v', `${r.state}${r.outcome ? ` / ${r.outcome}` : ''} · ${r.iterations} iter · ⛓ ${r.prefixDigest}`),
      h('span', 'admin-v', steps),
    );
    return box;
  }

  async function renderModules(el: El): Promise<void> {
    el.appendChild(h('p', 'muted', 'Loading the module index…'));
    try {
      const modules = (await host.api.modules()) as unknown as ModInfo[];
      el.innerHTML = '';
      for (const m of modules) {
        const box = h('div', '');
        const head = h('div', 'admin-row');
        head.append(
          h('span', 'admin-k', m.id),
          h('span', m.status === 'loaded' ? 'admin-v admin-ok' : 'admin-v admin-err', m.status),
          h('span', 'admin-v', m.title),
        );
        box.appendChild(head);
        if (m.loadError) box.appendChild(row('load error', m.loadError, 'admin-v admin-err'));
        for (const w of m.warnings) box.appendChild(row('warning', w, 'admin-v admin-warn'));
        if (m.tools.length) box.appendChild(row('tools', m.tools.map((t) => `${t.name}${t.handled ? '' : ' (unhandled)'}`).join(', ')));
        if (m.hooks.length) box.appendChild(row('hooks', m.hooks.join(', ')));
        el.appendChild(box);
      }
      if (!modules.length) el.appendChild(h('p', 'muted', 'No modules discovered.'));
    } catch (err) {
      el.innerHTML = '';
      el.appendChild(h('p', 'admin-err', `Modules failed: ${err instanceof Error ? err.message : 'unknown'}`));
    }
  }

  async function renderTrail(el: El): Promise<void> {
    el.appendChild(h('p', 'muted', 'Loading the recent trail (50)…'));
    try {
      const { records } = await host.api.get<{ records: TrailRecord[] }>('/api/trail?limit=50');
      el.innerHTML = '';
      el.appendChild(h('p', 'muted', `${records.length} records, newest first. The trail is the ground truth: dispatches, decisions, hooks — content-free by design.`));
      for (const r of records) el.appendChild(trailRow(r));
    } catch (err) {
      el.innerHTML = '';
      el.appendChild(h('p', 'admin-err', `Trail failed: ${err instanceof Error ? err.message : 'unknown'}`));
    }
  }

  return {
    mount(el) {
      body = el.querySelector('#admin-body');
      tabsEl = el.querySelector('#admin-tabs');
      if (tabsEl) {
        for (const t of TABS) {
          const b = h('button', 'admin-tab', t) as HTMLButtonElement;
          b.addEventListener('click', () => show(t));
          tabsEl.appendChild(b);
        }
      }
      show('Status');
    },
    unmount() { body = null; tabsEl = null; },
  };
}

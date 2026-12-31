import type { ModuleHostApi, ModuleStore } from 'ca:host';

// The admin store (Fidelity Step 6: v1's admin shape restored in the
// module frame). Every section renders from the backend's records via
// the brokered API, and every record string lands through textContent —
// this surface exists for troubleshooting, so it must never become an
// injection path from the very content it inspects. Its one write is
// module removal, through the core's admin endpoint, two-stepped here.

type El = HTMLElement;

function h(tag: string, cls: string, text?: string): El {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
function icon(name: string): El {
  const e = document.createElement('x-icon');
  e.textContent = name;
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
function relTime(ts: number): string {
  const s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
function localAreaLabel(rel: string): string {
  if (rel.startsWith('modules/_core/')) {
    const name = rel.slice('modules/_core/'.length).split('/')[0];
    return `modules/_core/${name}`;
  }
  if (rel.startsWith('authoring/') || rel === 'authoring') return 'authoring';
  if (rel.startsWith('starter/') || rel === 'starter') return 'starter';
  if (rel === 'root/AGENTS.md') return 'root rail';
  return rel;
}
function changedModuleNames(paths: string[]): Set<string> {
  const names = new Set<string>();
  for (const p of paths) {
    const m = /^modules\/_core\/([^/]+)(?:\/|$)/.exec(p);
    if (m) names.add(m[1]);
  }
  return names;
}
function changedAreaSummary(paths: string[]): string {
  const areas = [...new Set(paths.map(localAreaLabel))];
  if (!areas.length) return 'none';
  return areas.length <= 6 ? areas.join(', ') : `${areas.slice(0, 6).join(', ')} + ${areas.length - 6} more`;
}

interface Health { ok: boolean; image: string; phase: number; phaseLabel?: string; step: number; authConfigured: boolean }
interface Provider { configured: boolean; host: string; model: string }
interface ModShellInfo {
  version: number;
  application: boolean;
  launcher: boolean;
  settings: { id: string }[];
  commands: { id: string }[];
  menus: unknown[];
  status: unknown[];
  context: { id: string }[];
}
interface ModInfo {
  id: string; author: string; name: string; title: string; status: string; layers: string[];
  loadError: string | null; warnings: string[];
  tools: { name: string; handled: boolean }[];
  hooks: string[];
  widgets?: { id: string }[];
  hasView?: boolean;
  hasServer?: boolean;
  shell?: ModShellInfo;
}
type PresentationAddAction = 'settings-pane' | 'widget' | 'command' | 'background';
interface PresentationAddState { available: boolean; reason: string | null }
interface PresentationCapabilities {
  app: boolean; launcher: boolean; settings: boolean; widgets: boolean; commands: boolean;
  context: boolean; service: boolean; settingsPanes: string[]; widgetsDeclared: string[];
  commandsDeclared: string[]; contextProviders: string[]; tools: string[]; hasView: boolean; hasServer: boolean;
}
interface PresentationInfo {
  id: string; title: string; app: boolean; launcher: boolean; editable: boolean;
  commands: { id: string; title: string; visible: boolean; enabled: boolean }[];
  note?: string;
  capabilities?: PresentationCapabilities;
  addable?: Partial<Record<PresentationAddAction, PresentationAddState>>;
  addableActions?: PresentationAddAction[];
}
const CAPABILITY_BADGES: { key: string; label: string; detail: string; has: (m: ModInfo) => boolean }[] = [
  { key: 'app', label: 'App', detail: 'Application (shell.app)', has: (m) => m.shell?.application === true },
  { key: 'settings', label: 'Settings', detail: 'Contributes a Settings pane', has: (m) => (m.shell?.settings?.length ?? 0) > 0 },
  { key: 'widgets', label: 'Widgets', detail: 'Declares Desktop/Space widgets', has: (m) => (m.widgets?.length ?? 0) > 0 },
  { key: 'commands', label: 'Commands', detail: 'Declares shell commands', has: (m) => (m.shell?.commands?.length ?? 0) > 0 },
  { key: 'context', label: 'Context', detail: 'Contributes Agent context providers', has: (m) => (m.shell?.context?.length ?? 0) > 0 },
  { key: 'service', label: 'Service', detail: 'Has a server half or declared tools', has: (m) => m.hasServer === true || (m.tools?.length ?? 0) > 0 },
];
const PRESENTATION_ADD_ACTIONS: { action: PresentationAddAction; label: string; description: string }[] = [
  { action: 'settings-pane', label: 'Add Settings pane', description: 'Creates settings-pane.html + settings-pane.ts and declares a Settings pane.' },
  { action: 'widget', label: 'Add widget', description: 'Creates ext/widgets/card.html + panel.ts and declares a Desktop/Space widget.' },
  { action: 'command', label: 'Add menu & command', description: 'Adds an Open route command and active-app menu for this module’s view.' },
  { action: 'background', label: 'Add background service', description: 'Creates server.ts with a starter storage tool and declares the server + tool.' },
];
interface SystemCommit { hash: string; subject: string; paths: string[] }
interface SystemStatus { available: boolean; version: string; recovery: boolean; seededCommit: string | null; liveCommit: string | null; targetCommit: string | null; state: string; action?: string; message: string | null; localCommits: number; localLog: SystemCommit[]; changedPaths: string[]; releaseChangedPaths: string[] }
interface ChatMsg { role: string; content: string; tool_calls?: { function: { name: string } }[] }
interface TrailRecord { turnId: string; sessionId: string; state: string; startedTs: number; endedTs: number | null; outcome: string | null; model: string; iterations: number; prefixDigest: string; tokens?: number | null; steps: { kind: string; tool?: string; status?: string; module?: string; hook?: string }[] }
interface VersionEntry { hash: string; ts: number; subject: string }
interface PromptSection { name: string; chars: number; tokens: number; text: string }
interface PromptSnapshot { ts: number; turnId: string; model: string; prefixDigest: string; totalTokens: number; sections: PromptSection[] }

const TABS = [
  { id: 'Dashboard', icon: 'space_dashboard' },
  { id: 'Status', icon: 'monitoring' },
  { id: 'Sessions', icon: 'forum' },
  { id: 'Modules', icon: 'package_2' },
  { id: 'System', icon: 'upgrade' },
  { id: 'Diagnostics', icon: 'analytics' },
  { id: 'Prompt', icon: 'receipt_long' },
] as const;
type Tab = (typeof TABS)[number]['id'];

export function createStore(host: ModuleHostApi): ModuleStore {
  let body: El | null = null;
  let tabsEl: El | null = null;
  let currentTab: Tab = 'Dashboard';
  let live = false;
  let ctxSeq = 0;
  let offRefresh: (() => void) | null = null;

  async function publishContext(): Promise<void> {
    const seq = ++ctxSeq;
    const ok = await host.shell.publishContext('admin', {
      summary: `Admin — viewing ${currentTab}.`,
      actions: ['open', 'refresh'],
    });
    if (seq !== ctxSeq) return;
    if (!live && ok) host.shell.clearContext('admin');
  }

  function tabFromHash(): Tab | null {
    const m = /^#\/m\/_core\/admin(?:\?(.*))?$/.exec(window.location.hash);
    if (!m) return null;
    const params = new URLSearchParams(m[1] ?? '');
    const id = params.get('tab');
    const found = id
      ? TABS.find((t) => t.id.toLowerCase() === id.toLowerCase())
      : TABS.find((t) => t.id === 'Dashboard');
    return found ? found.id : null;
  }

  function onHashChange(): void {
    if (!body) return;
    const wanted = tabFromHash();
    if (wanted && wanted !== currentTab) show(wanted);
  }

  function show(tab: Tab): void {
    currentTab = tab;
    if (tabsEl) for (const b of [...tabsEl.children] as El[]) {
      const active = b.dataset.tab === tab;
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', active ? 'true' : 'false');
      b.tabIndex = active ? 0 : -1;
    }
    if (body) body.setAttribute('aria-labelledby', `admin-tab-${tab.toLowerCase()}`);
    if (!body) return;
    body.innerHTML = '';
    if (tab === 'Dashboard') renderDashboard(body);
    if (tab === 'Status') void renderStatus(body);
    if (tab === 'Sessions') void renderSessions(body);
    if (tab === 'Modules') void renderModules(body);
    if (tab === 'System') void renderSystem(body);
    if (tab === 'Diagnostics') void renderDiagnostics(body);
    if (tab === 'Prompt') void renderPrompt(body);
    void publishContext();
  }

  function route(hash: string): void { window.location.hash = hash; }

  // v1's launch surface: the info card and the grid of big doors.
  function renderDashboard(el: El): void {
    const info = h('div', 'admin-card admin-info');
    const p = h('p', '');
    p.append(icon('settings'), document.createTextNode(' This is the administration area of Constellation Agent. It is part of the framework firmware and is intentionally unmodifiable. This area can be used to fix problems when customware breaks or to help with customware development. Standard maintenance and enhancements can be done with standard Constellation Agent itself.'));
    info.appendChild(p);
    el.appendChild(info);
    const grid = h('div', 'admin-launch-grid');
    const cards: { icon?: string; avatar?: string; label: string; run: () => void }[] = [
      { avatar: '/static/helmet.webp', label: 'Admin agent', run: () => route('#/m/_core/agent') },
      { icon: 'folder_open', label: 'Files', run: () => route('#/m/_core/file-explorer') },
      { icon: 'history', label: 'Time Travel', run: () => route('#/m/_core/time-travel') },
      { icon: 'package_2', label: 'Modules', run: () => show('Modules') },
      { icon: 'exit_to_app', label: 'Leave admin area', run: () => route('#/') },
    ];
    for (const c of cards) {
      const b = h('button', 'admin-launch-card') as HTMLButtonElement;
      if (c.avatar) {
        const img = document.createElement('img');
        img.src = c.avatar; img.alt = ''; img.className = 'admin-launch-avatar';
        b.appendChild(img);
      } else if (c.icon) {
        b.appendChild(icon(c.icon));
      }
      b.appendChild(h('span', '', c.label));
      b.addEventListener('click', c.run);
      grid.appendChild(b);
    }
    el.appendChild(grid);
  }

  async function renderStatus(el: El): Promise<void> {
    el.appendChild(h('p', 'muted', 'Loading status…'));
    try {
      const health = await host.api.get<Health>('/health');
      const provider = await host.api.get<Provider>('/api/admin/provider');
      const modules = await host.api.modules();
      el.innerHTML = '';
      const card = h('div', 'admin-card');
      card.append(
        row('engine', health.image),
        row('phase', `${health.phaseLabel ?? health.phase} — step ${health.step}`),
        row('auth', health.authConfigured ? 'configured' : 'not configured'),
        row('provider', provider.configured ? `${provider.host}` : 'no key set', provider.configured ? 'admin-v admin-ok' : 'admin-v admin-err'),
        row('model', provider.model || '—'),
        row('modules', `${modules.filter((m) => m.status === 'loaded').length} loaded, ${modules.filter((m) => m.status !== 'loaded').length} not loaded`),
      );
      el.appendChild(card);
    } catch (err) {
      el.innerHTML = '';
      el.appendChild(h('p', 'admin-err', `Status failed: ${err instanceof Error ? err.message : 'unknown'}`));
    }
  }

  async function renderSessions(el: El): Promise<void> {
    el.appendChild(h('p', 'muted', 'The dedicated chat-sessions inspector — pick a session to read its turns and its trail.'));
    // The split form, where it serves the diagnostics: list beside reader.
    const split = h('div', 'admin-split');
    const listBox = h('div', 'admin-split-list');
    const detail = h('div', 'admin-split-detail');
    detail.appendChild(h('p', 'muted', 'Pick a session.'));
    split.append(listBox, detail);
    el.appendChild(split);
    try {
      const { sessions } = await host.api.get<{ sessions: string[] }>('/api/sessions');
      if (!sessions.length) listBox.appendChild(h('p', 'muted', 'No sessions yet.'));
      for (const id of sessions) {
        const r = h('div', 'admin-row clickable');
        r.append(h('span', 'admin-v', id));
        r.addEventListener('click', () => {
          for (const s of [...listBox.children] as El[]) s.classList.remove('selected');
          r.classList.add('selected');
          void inspectSession(detail, id);
        });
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
        // Full bodies (Fidelity Step 6): v1's inspection showed the
        // whole message; the old silent 2,000-char cut is gone.
        box.appendChild(h('div', 'admin-text', text));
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
    const head = h('div', 'admin-modules-head');
    head.appendChild(h('h3', '', 'Installed modules'));
    const search = document.createElement('input');
    search.type = 'search';
    search.placeholder = 'Search author or module name';
    search.className = 'admin-search';
    const area = document.createElement('select');
    area.className = 'admin-area';
    for (const [v, label] of [['all', 'All areas'], ['writable', 'Private layer'], ['system', 'System layer'], ['image', 'Runtime fallback']] as const) {
      const o = document.createElement('option');
      o.value = v; o.textContent = label;
      area.appendChild(o);
    }
    const refresh = h('button', 'admin-btn', 'Refresh') as HTMLButtonElement;
    head.append(search, area, refresh);
    el.appendChild(head);
    const list = h('div', '');
    list.appendChild(h('p', 'muted', 'Loading the module index…'));
    el.appendChild(list);

    let modules: ModInfo[] = [];
    let localChangedModules = new Set<string>();
    let acceptedVersion = '';
    let openPresentationId: string | null = null;
    const paint = (): void => {
      const q = search.value.trim().toLowerCase();
      const a = area.value;
      list.innerHTML = '';
      const visible = modules.filter((m) =>
        (a === 'all' || m.layers.includes(a)) &&
        (!q || m.id.toLowerCase().includes(q) || m.title.toLowerCase().includes(q)));
      if (!visible.length) list.appendChild(h('p', 'muted', modules.length ? 'No modules match.' : 'No modules discovered.'));
      for (const m of visible) {
        list.appendChild(moduleCard(m, () => { openPresentationId = null; void load(false); }, {
          startOpen: openPresentationId === m.id,
          setOpen: (open: boolean) => {
            if (open) openPresentationId = m.id;
            else if (openPresentationId === m.id) openPresentationId = null;
          },
          reloadWithPanel: () => {
            openPresentationId = m.id;
            void load(false);
          },
        }, m.author === '_core' && localChangedModules.has(m.name), acceptedVersion));
      }
    };
    const load = async (rescan: boolean): Promise<void> => {
      try {
        modules = (rescan
          ? (await host.api.post<{ modules: ModInfo[] }>('/api/admin/modules/rescan', {})).modules
          : (await host.api.modules())) as unknown as ModInfo[];
        const sys = await host.api.get<{ status: SystemStatus }>('/api/system/status').catch(() => null);
        localChangedModules = changedModuleNames(sys?.status.changedPaths ?? []);
        acceptedVersion = sys?.status.version ?? '';
        if (rescan) window.dispatchEvent(new Event('ca:shell-registry-changed'));
        paint();
      } catch (err) {
        list.innerHTML = '';
        list.appendChild(h('p', 'admin-err', `Modules failed: ${err instanceof Error ? err.message : 'unknown'}`));
      }
    };
    search.addEventListener('input', paint);
    area.addEventListener('change', paint);
    refresh.addEventListener('click', () => void load(true));
    await load(false);
  }

  function renderPresentationForm(panel: El, info: PresentationInfo, url: string, onClose: () => void, onChanged: () => void, onAdded: () => void): void {
    panel.replaceChildren();
    const head = h('div', 'admin-presentation-head');
    head.append(h('strong', '', 'Presentation & Integration'), h('span', 'muted', info.id));
    panel.appendChild(head);
    panel.appendChild(h('p', 'admin-presentation-note muted', 'Presentation flags edit module.yaml in place. Add capability creates only missing files and appends their declarations; existing files, declarations, tools, and private module data are never overwritten. Every change is a versioned private-layer commit.'));
    if (info.note) panel.appendChild(h('p', 'admin-presentation-note muted', info.note));

    const form = h('div', 'admin-presentation-form');
    const flags = h('div', 'admin-presentation-fields');
    const appLabel = h('label', 'admin-check') as HTMLLabelElement;
    const appInput = document.createElement('input');
    appInput.type = 'checkbox';
    appInput.checked = info.app;
    appLabel.append(appInput, h('span', '', 'Application (shell.app)'));
    const launcherLabel = h('label', 'admin-check') as HTMLLabelElement;
    const launcherInput = document.createElement('input');
    launcherInput.type = 'checkbox';
    launcherInput.checked = info.launcher;
    launcherLabel.append(launcherInput, h('span', '', 'Launcher entry (shell.launcher)'));
    flags.append(appLabel, launcherLabel);
    form.appendChild(flags);

    const commandInputs: { id: string; visible: HTMLInputElement; enabled: HTMLInputElement }[] = [];
    const commands = info.commands ?? [];
    if (commands.length) {
      form.appendChild(h('h4', 'admin-presentation-subhead', 'Declared commands'));
      for (const cmd of commands) {
        const rowEl = h('div', 'admin-presentation-cmd');
        rowEl.appendChild(h('span', 'admin-presentation-cmd-title', `${cmd.title} (${cmd.id})`));
        const visibleLabel = h('label', 'admin-check') as HTMLLabelElement;
        const visibleInput = document.createElement('input');
        visibleInput.type = 'checkbox';
        visibleInput.checked = cmd.visible;
        visibleLabel.append(visibleInput, h('span', '', 'Visible'));
        const enabledLabel = h('label', 'admin-check') as HTMLLabelElement;
        const enabledInput = document.createElement('input');
        enabledInput.type = 'checkbox';
        enabledInput.checked = cmd.enabled;
        enabledLabel.append(enabledInput, h('span', '', 'Enabled'));
        rowEl.append(visibleLabel, enabledLabel);
        form.appendChild(rowEl);
        commandInputs.push({ id: cmd.id, visible: visibleInput, enabled: enabledInput });
      }
    }
    panel.appendChild(form);

    const errorEl = h('p', 'admin-err admin-presentation-error');
    errorEl.setAttribute('role', 'alert');
    errorEl.hidden = true;
    panel.appendChild(errorEl);
    const setError = (message: string): void => {
      errorEl.textContent = message;
      errorEl.hidden = !message;
    };

    const addSection = h('div', 'admin-presentation-add');
    addSection.appendChild(h('h4', 'admin-presentation-subhead', 'Add capability'));
    addSection.appendChild(h('p', 'admin-presentation-note muted', 'Non-destructive: a new capability writes only files that do not exist yet and appends its manifest declaration.'));
    const addList = h('div', 'admin-add-actions');
    for (const option of PRESENTATION_ADD_ACTIONS) {
      const state = info.addable?.[option.action];
      const available = state ? state.available : false;
      const reason = state?.reason ?? (info.addable ? 'unavailable' : 'reload the panel to see add options');
      const rowEl = h('div', 'admin-add-action');
      const addBtn = h('button', 'admin-btn admin-add-btn', option.label) as HTMLButtonElement;
      addBtn.type = 'button';
      addBtn.setAttribute('aria-label', `${option.label} for ${info.id}`);
      if (!available) {
        addBtn.disabled = true;
        addBtn.title = reason;
      }
      const desc = h('span', 'admin-add-desc muted', available ? option.description : `${option.description} Unavailable: ${reason}.`);
      addBtn.addEventListener('click', () => {
        setError('');
        addBtn.disabled = true;
        void host.api.post<{ ok: boolean }>(url, { add: option.action })
          .then(() => {
            host.toast(`${option.label} added.`, 'success');
            window.dispatchEvent(new Event('ca:shell-registry-changed'));
            onAdded();
          })
          .catch((err) => {
            setError(`${option.label} failed: ${err instanceof Error ? err.message : 'unknown'}`);
            addBtn.disabled = false;
          });
      });
      rowEl.append(addBtn, desc);
      addList.appendChild(rowEl);
    }
    addSection.appendChild(addList);
    panel.appendChild(addSection);

    const actions = h('div', 'admin-presentation-actions');
    const save = h('button', 'admin-btn', 'Save presentation') as HTMLButtonElement;
    const cancel = h('button', 'admin-btn', 'Cancel') as HTMLButtonElement;
    save.addEventListener('click', () => {
      setError('');
      if (launcherInput.checked && !appInput.checked) {
        setError('Launcher requires Application — turn Application on or Launcher off.');
        return;
      }
      const commandsPatch: Record<string, { visible?: boolean; enabled?: boolean }> = {};
      for (const c of commandInputs) commandsPatch[c.id] = { visible: c.visible.checked, enabled: c.enabled.checked };
      const patch: { app: boolean; launcher: boolean; commands?: Record<string, { visible?: boolean; enabled?: boolean }> } = {
        app: appInput.checked,
        launcher: launcherInput.checked,
      };
      if (commandInputs.length) patch.commands = commandsPatch;
      save.disabled = true;
      void host.api.post<{ ok: boolean; loaded?: boolean }>(url, patch)
        .then(() => {
          host.toast('Presentation saved.', 'success');
          window.dispatchEvent(new Event('ca:shell-registry-changed'));
          onChanged();
        })
        .catch((err) => {
          setError(`Save failed: ${err instanceof Error ? err.message : 'unknown'}`);
          save.disabled = false;
        });
    });
    cancel.addEventListener('click', onClose);
    actions.append(save, cancel);
    panel.appendChild(actions);
  }

  function moduleCard(
    m: ModInfo,
    onChanged: () => void,
    panelHooks: { startOpen: boolean; setOpen: (open: boolean) => void; reloadWithPanel: () => void },
    locallyModified = false,
    acceptedVersion = '',
  ): El {
    const box = h('div', 'admin-card admin-module');
    const head = h('div', 'admin-module-head');
    head.append(
      h('span', 'admin-module-id', m.id),
      h('span', m.status === 'loaded' ? 'admin-v admin-ok' : 'admin-v admin-err', m.status),
      h('span', 'admin-v', m.title),
    );
    box.appendChild(head);
    // Context row: which layers hold it — v1's layer/owner line.
    const ctx = h('div', 'admin-module-ctx');
    for (const layer of m.layers) ctx.appendChild(h('span', 'admin-chip', layer === 'writable' ? 'Private layer' : layer === 'system' ? 'System layer' : 'Runtime fallback'));
    if (locallyModified) {
      const chip = h('span', 'admin-chip admin-chip-local', 'Locally modified');
      chip.title = `Changed since accepted release${acceptedVersion ? ` ${acceptedVersion}` : ''}; export from Admin → System when ready to promote.`;
      ctx.appendChild(chip);
    }
    if (m.layers.includes('writable') && m.layers.includes('image')) ctx.appendChild(h('span', 'muted', 'the private module shadows the shipped source layer'));
    if (m.layers.includes('system')) ctx.appendChild(h('span', 'muted', 'editable product source — reset from Admin → System'));
    box.appendChild(ctx);
    // Capability badges from live ModuleInfo.
    const caps = CAPABILITY_BADGES.filter((cap) => cap.has(m));
    if (caps.length) {
      const capsRow = h('div', 'admin-module-caps');
      capsRow.setAttribute('role', 'list');
      capsRow.setAttribute('aria-label', `Capabilities for ${m.id}`);
      for (const cap of caps) {
        const badge = h('span', `admin-chip admin-capability admin-capability-${cap.key}`, cap.label);
        badge.setAttribute('role', 'listitem');
        badge.title = cap.detail;
        capsRow.appendChild(badge);
      }
      box.appendChild(capsRow);
    }
    // Git line for the owning repository: Last touch for private or product source.
    if (m.layers.includes('writable') || m.layers.includes('system')) {
      const gitLine = h('div', 'admin-module-git muted', 'layer record: …');
      box.appendChild(gitLine);
      const sourcePath = m.layers.includes('system') ? `modules/_core/${m.name}` : `modules/${m.author}/${m.name}`;
      const scope = m.layers.includes('system') ? 'system' : 'private';
      void host.api.get<{ entries: VersionEntry[] }>(`/api/versioning/file?path=${encodeURIComponent(sourcePath)}&scope=${scope}&limit=1`)
        .then((r) => {
          const e = r.entries[0];
          gitLine.textContent = e ? `layer record: ${relTime(e.ts)} · ${e.subject} · ${e.hash}` : 'layer record: no commits yet';
        })
        .catch(() => { gitLine.textContent = 'layer record: unavailable'; });
    }
    if (m.loadError) box.appendChild(row('load error', m.loadError, 'admin-v admin-err'));
    for (const w of m.warnings) box.appendChild(row('warning', w, 'admin-v admin-warn'));
    if (m.tools.length) box.appendChild(row('tools', m.tools.map((t) => `${t.name}${t.handled ? '' : ' (unhandled)'}`).join(', ')));
    if (m.hooks.length) box.appendChild(row('hooks', m.hooks.join(', ')));
    // Actions: removal exists only for private L2 modules (v1's
    // canWrite rule); image modules explain themselves, disabled.
    // Presentation & Integration editing is also private-only and
    // non-destructive (OS Item 6); shipped modules point to System.
    const actions = h('div', 'admin-module-actions');
    let presentationPanel: El | null = null;
    if (m.layers.includes('writable')) {
      const presentationBtn = h('button', 'admin-btn', 'Presentation & Integration') as HTMLButtonElement;
      presentationBtn.setAttribute('aria-expanded', 'false');
      const panel = h('div', 'admin-presentation');
      panel.id = `admin-presentation-${`${m.author}-${m.name}`.replace(/[^A-Za-z0-9_-]/g, '-')}`;
      panel.setAttribute('role', 'region');
      panel.setAttribute('aria-label', `Presentation and Integration for ${m.id}`);
      panel.hidden = true;
      presentationBtn.setAttribute('aria-controls', panel.id);
      const closePanel = (): void => {
        panel.hidden = true;
        presentationBtn.setAttribute('aria-expanded', 'false');
        panelHooks.setOpen(false);
      };
      const openPanel = (): void => {
        panelHooks.setOpen(true);
        presentationBtn.setAttribute('aria-expanded', 'true');
        panel.hidden = false;
        panel.replaceChildren(h('p', 'muted', 'Loading presentation…'));
        const url = `/api/admin/modules/${encodeURIComponent(m.author)}/${encodeURIComponent(m.name)}/presentation`;
        void host.api.get<PresentationInfo>(url)
          .then((info) => renderPresentationForm(panel, info, url, closePanel, onChanged, panelHooks.reloadWithPanel))
          .catch((err) => {
            panel.replaceChildren(h('p', 'admin-err', `Presentation unavailable: ${err instanceof Error ? err.message : 'unknown'}`));
          });
      };
      presentationBtn.addEventListener('click', () => {
        if (!panel.hidden) {
          closePanel();
          return;
        }
        openPanel();
      });
      panel.addEventListener('keydown', (e) => {
        if ((e as KeyboardEvent).key === 'Escape') {
          closePanel();
          presentationBtn.focus();
        }
      });
      actions.appendChild(presentationBtn);
      presentationPanel = panel;
      const remove = h('button', 'admin-btn danger', 'Remove') as HTMLButtonElement;
      remove.addEventListener('click', () => {
        actions.innerHTML = '';
        const note = h('span', 'muted', m.layers.includes('image')
          ? `Remove the writable copy of ${m.id}? The image copy will take over.`
          : `Remove ${m.id} from private L2? Its files are deleted; the removal is a versioned private change. Product modules in L1 are reset from Admin → System instead.`);
        const confirm = h('button', 'admin-btn danger', 'Confirm remove') as HTMLButtonElement;
        const cancel = h('button', 'admin-btn', 'Cancel') as HTMLButtonElement;
        cancel.addEventListener('click', () => { if (body) show('Modules'); });
        confirm.addEventListener('click', () => {
          confirm.disabled = true;
          void host.api.del(`/api/admin/modules/${encodeURIComponent(m.author)}/${encodeURIComponent(m.name)}`)
            .then(() => { if (body) show('Modules'); })
            .catch((err) => { note.textContent = `Remove failed: ${err instanceof Error ? err.message : 'unknown'}`; confirm.disabled = false; });
        });
        actions.append(note, confirm, cancel);
      });
      actions.appendChild(remove);
    } else {
      const remove = h('button', 'admin-btn', 'Remove') as HTMLButtonElement;
      remove.disabled = true;
      remove.title = m.layers.includes('system') ? 'Product source — edit it or reset it from the System tab.' : 'Runtime fallback only — not removable here.';
      actions.appendChild(remove);
      actions.appendChild(h('span', 'admin-module-note muted', m.author === '_core' || m.layers.includes('system')
        ? 'Shipped module — edit presentation flags through Admin → System with gated system_edit.'
        : 'Presentation editing applies to private L2 modules only.'));
    }
    box.appendChild(actions);
    if (presentationPanel) box.appendChild(presentationPanel);
    if (presentationPanel && panelHooks.startOpen) {
      const openBtn = [...actions.children].find((el) => el.textContent === 'Presentation & Integration') as HTMLButtonElement | undefined;
      openBtn?.click();
    }
    return box;
  }

  async function renderSystem(el: El): Promise<void> {
    el.appendChild(h('p', 'muted', 'Loading system layer…'));
    try {
      const res = await host.api.get<{ status: SystemStatus }>('/api/system/status');
      const s = res.status;
      el.innerHTML = '';
      const card = h('div', 'admin-card');
      card.append(
        row('state', s.state + (s.action ? ` (${s.action})` : ''), s.state === 'error' || s.state === 'conflict' ? 'admin-v admin-err' : 'admin-v admin-ok'),
        row('recovery mode', s.recovery ? 'ON — writable modules disabled' : 'off', s.recovery ? 'admin-v admin-warn' : 'admin-v'),
        row('release version', s.version),
        row('accepted release', s.seededCommit ?? '—'),
        row('live product', s.liveCommit ?? '—'),
        row('offered target', s.targetCommit ?? '—'),
        row('local product commits', String(s.localCommits)),
        row('changed product areas', changedAreaSummary(s.changedPaths)),
        row('changed product paths', s.changedPaths.length ? s.changedPaths.join(', ') : 'none'),
        row('release changes', s.releaseChangedPaths.length ? s.releaseChangedPaths.join(', ') : 'none'),
      );
      if (s.message) card.appendChild(row('message', s.message, s.state === 'error' || s.state === 'conflict' ? 'admin-v admin-err' : 'admin-v'));
      el.appendChild(card);
      const actions = h('div', 'admin-module-actions');
      const run = (label: string, path: string, body: unknown = {}, danger = false): HTMLButtonElement => {
        const b = h('button', `admin-btn${danger ? ' danger' : ''}`, label) as HTMLButtonElement;
        b.addEventListener('click', () => {
          b.disabled = true;
          void host.api.post(path, body).then(() => { host.toast(`${label} done.`, 'success'); if (body) show('System'); })
            .catch((err) => { host.toast(`${label} failed: ${err instanceof Error ? err.message : 'unknown'}`, 'error'); b.disabled = false; });
        });
        return b;
      };
      if (s.state === 'pending' && !s.recovery) {
        actions.appendChild(run('Apply on next start', '/api/system/request-update'));
        actions.appendChild(run('Keep mine / defer this release', '/api/system/defer-update'));
      }
      if (s.state === 'conflict' && !s.recovery) actions.appendChild(run('Keep mine / defer this release', '/api/system/defer-update'));
      const showDiff = (scope: 'local' | 'release', label: string): void => {
        void host.api.get<{ text: string; truncated: boolean }>(`/api/system/diff?scope=${scope}`).then((d) => {
          const pre = h('pre', 'admin-system-diff', d.text.slice(0, 120000) + (d.truncated ? '\n[truncated]' : ''));
          el.appendChild(pre);
        }).catch((err) => host.toast(`${label} failed: ${err instanceof Error ? err.message : 'unknown'}`, 'error'));
      };
      const localDiffBtn = h('button', 'admin-btn', 'View local changes') as HTMLButtonElement;
      localDiffBtn.addEventListener('click', () => showDiff('local', 'Local diff'));
      if (!s.changedPaths.length) localDiffBtn.disabled = true;
      const diffBtn = h('button', 'admin-btn', 'View release diff') as HTMLButtonElement;
      diffBtn.addEventListener('click', () => showDiff('release', 'Release diff'));
      const exportBtn = h('button', 'admin-btn', 'Export product bundle') as HTMLButtonElement;
      exportBtn.addEventListener('click', () => {
        exportBtn.disabled = true;
        void host.api.download('/api/system/export', 'ca2-product.bundle')
          .then(() => host.toast('Product bundle exported — promote it with habitat/drills/promote-product-export.sh.', 'success'))
          .catch((err) => host.toast(`Export refused: ${err instanceof Error ? err.message : 'unknown'}`, 'error'))
          .finally(() => { exportBtn.disabled = false; });
      });
      actions.append(localDiffBtn, diffBtn, exportBtn);
      el.appendChild(actions);
      el.appendChild(h('p', 'admin-presentation-note muted', 'Export is a public product handoff only. On the host, run habitat/drills/promote-product-export.sh with this bundle, a branch name, and the next version; CA never pushes or holds a network remote.'));
      if (s.localLog.length) {
        el.appendChild(h('h3', '', `Local product changes since ${s.version}`));
        for (const c of s.localLog) {
          const line = h('div', 'admin-row admin-local-commit');
          line.title = c.paths.join('\n');
          line.append(
            h('span', 'admin-k', c.hash),
            h('span', 'admin-v', c.subject),
            h('span', 'muted', changedAreaSummary(c.paths)),
          );
          el.appendChild(line);
        }
      }
      if (!s.recovery) {
        const resetAll = h('button', 'admin-btn danger', 'Restore all product to accepted release') as HTMLButtonElement;
        resetAll.addEventListener('click', () => {
          void host.ui.confirm('Restore every product path to the last accepted release? This creates a recoverable product commit and never touches private data.').then((ok) => {
            if (!ok) return;
            void host.api.post('/api/system/reset-all', {}).then(() => show('System'))
              .catch((err) => host.toast(`Restore failed: ${err instanceof Error ? err.message : 'unknown'}`, 'error'));
          });
        });
        el.appendChild(resetAll);
      }
      const mods = (await host.api.modules()) as unknown as ModInfo[];
      const shipped = mods.filter((m) => m.author === '_core');
      const localModules = changedModuleNames(s.changedPaths);
      if (shipped.length) {
        el.appendChild(h('h3', '', 'Shipped product modules'));
        for (const m of shipped) {
          const line = h('div', 'admin-row');
          line.append(h('span', 'admin-k', m.id), h('span', 'admin-v', m.status));
          if (localModules.has(m.name)) {
            const chip = h('span', 'admin-chip admin-chip-local', 'Locally modified');
            chip.title = `Changed since accepted release ${s.version}`;
            line.appendChild(chip);
          }
          if (!s.recovery) {
            const reset = h('button', 'admin-btn', 'Reset to accepted') as HTMLButtonElement;
            reset.addEventListener('click', () => {
              reset.disabled = true;
              void host.api.post('/api/system/reset-module', { path: `modules/_core/${m.name}` }).then(() => show('System'))
                .catch((err) => { host.toast(`Reset failed: ${err instanceof Error ? err.message : 'unknown'}`, 'error'); reset.disabled = false; });
            });
            line.appendChild(reset);
            if (s.state === 'pending') {
              const take = h('button', 'admin-btn', 'Take shipped') as HTMLButtonElement;
              take.addEventListener('click', () => {
                take.disabled = true;
                void host.api.post('/api/system/take-shipped', { path: `modules/_core/${m.name}` }).then(() => show('System'))
                  .catch((err) => { host.toast(`Take shipped failed: ${err instanceof Error ? err.message : 'unknown'}`, 'error'); take.disabled = false; });
              });
              line.appendChild(take);
            }
          }
          el.appendChild(line);
        }
      }
    } catch (err) {
      el.innerHTML = '';
      el.appendChild(h('p', 'admin-err', `System layer failed: ${err instanceof Error ? err.message : 'unknown'}`));
    }
  }

  // Prompt inspection (Fidelity Step 12): what the model was shown on
  // a session's most recent turn — the stable prefix, each transient
  // section, and the history, with per-section token estimates and
  // the text itself. All record content renders via textContent
  // (this module's standing rule).
  async function renderPrompt(el: El): Promise<void> {
    el.appendChild(h('p', 'muted', 'Loading sessions…'));
    let sessions: string[] = [];
    try {
      sessions = (await host.api.get<{ sessions: string[] }>('/api/sessions')).sessions;
    } catch { /* the empty state below covers it */ }
    el.innerHTML = '';
    el.appendChild(h('p', 'muted', 'The assembled prompt of a session\'s most recent turn, captured by the engine as first sent — prefix, transient sections, history. Token counts are estimates (chars ÷ 4), the same measure the rest of the habitat uses.'));
    if (!sessions.length) {
      el.appendChild(h('p', 'muted', 'No sessions on record yet.'));
      return;
    }
    const picker = document.createElement('select');
    picker.className = 'admin-select';
    for (const id of sessions) {
      const o = document.createElement('option');
      o.value = id; o.textContent = id;
      picker.appendChild(o);
    }
    const view = h('div', 'admin-prompt-view');
    const load = async (): Promise<void> => {
      view.replaceChildren(h('p', 'muted', 'Loading the snapshot…'));
      try {
        const { prompt } = await host.api.get<{ prompt: PromptSnapshot }>(`/api/sessions/${encodeURIComponent(picker.value)}/prompt`);
        view.replaceChildren();
        view.appendChild(h('p', 'muted', `${new Date(prompt.ts).toLocaleString()} · model ${prompt.model} · prefix ${prompt.prefixDigest} · ≈ ${prompt.totalTokens.toLocaleString()} tokens in ${prompt.sections.length} sections`));
        for (const s of prompt.sections) {
          const row = h('div', 'admin-prompt-section');
          const head = h('div', 'admin-prompt-head');
          head.appendChild(h('strong', '', s.name));
          head.appendChild(h('span', 'muted', `≈ ${s.tokens.toLocaleString()} tokens · ${s.chars.toLocaleString()} chars`));
          const bar = h('div', 'admin-prompt-bar');
          const fill = h('div', 'admin-prompt-fill');
          fill.style.width = `${Math.max(1, Math.round((s.tokens / Math.max(1, prompt.totalTokens)) * 100))}%`;
          bar.appendChild(fill);
          const details = document.createElement('details');
          const summary = document.createElement('summary');
          summary.textContent = 'Section text';
          const pre = document.createElement('pre');
          pre.className = 'admin-prompt-text';
          pre.textContent = s.text;
          details.append(summary, pre);
          row.append(head, bar, details);
          view.appendChild(row);
        }
      } catch {
        view.replaceChildren(h('p', 'muted', 'No prompt snapshot for this session yet — snapshots are captured on every turn; run a turn in this session and look again.'));
      }
    };
    picker.addEventListener('change', () => { void load(); });
    el.append(picker, view);
    await load();
  }

  // Diagnostics (Parity Batch 13): v1's diagnostics page anatomy over
  // the same trail — stat cards, outcome filter, search, per-turn rows
  // with outcome badges, and the step chain one click down. A started
  // record with no finished pair is an orphan: v1 badged those turns
  // STALLED — NO FINISH RECORD, and so does this.
  function fmtDuration(ms: number | null): string {
    if (ms === null || ms < 0) return '—';
    if (ms < 1000) return `${Math.round(ms)} ms`;
    return `${(ms / 1000).toFixed(1)} s`;
  }
  const OUTCOME_BADGES: Record<string, { label: string; tone: string }> = {
    answered: { label: 'ANSWERED', tone: 'ok' },
    error: { label: 'ERROR', tone: 'bad' },
    stalled: { label: 'STALLED', tone: 'bad' },
    stopped: { label: 'STOPPED', tone: 'warn' },
    held: { label: 'HELD', tone: 'warn' },
    'display-refused': { label: 'DISPLAY REFUSED', tone: 'bad' },
    orphan: { label: 'STALLED — NO FINISH RECORD', tone: 'bad' },
  };

  async function renderDiagnostics(el: El): Promise<void> {
    const head = h('div', 'admin-modules-head');
    head.appendChild(h('h3', '', 'Diagnostics'));
    const refresh = h('button', 'admin-btn', 'Refresh') as HTMLButtonElement;
    head.appendChild(refresh);
    el.appendChild(head);
    el.appendChild(h('p', 'muted', 'The trail is the ground truth: dispatches, decisions, hooks — content-free by design. A turn that began and never finished is badged stalled.'));
    const stats = h('div', 'admin-stats');
    el.appendChild(stats);
    const controls = h('div', 'admin-diag-controls');
    const outcomeSel = document.createElement('select');
    outcomeSel.className = 'admin-area';
    outcomeSel.setAttribute('aria-label', 'Filter by outcome');
    for (const [v, label] of [['all', 'All outcomes'], ['answered', 'Answered'], ['error', 'Errors'], ['held', 'Held'], ['stalled', 'Stalled (incl. orphans)'], ['stopped', 'Stopped'], ['display-refused', 'Display refused']] as const) {
      const o = document.createElement('option');
      o.value = v; o.textContent = label;
      outcomeSel.appendChild(o);
    }
    const search = document.createElement('input');
    search.type = 'search';
    search.placeholder = 'Search tool names or model…';
    search.className = 'admin-search';
    const countSel = document.createElement('select');
    countSel.className = 'admin-area';
    countSel.setAttribute('aria-label', 'Records to load');
    for (const n of [50, 200, 500]) {
      const o = document.createElement('option');
      o.value = String(n); o.textContent = `Last ${n}`;
      countSel.appendChild(o);
    }
    controls.append(outcomeSel, search, countSel);
    el.appendChild(controls);
    const list = h('div', '');
    list.appendChild(h('p', 'muted', 'Loading the trail…'));
    el.appendChild(list);

    let records: TrailRecord[] = [];
    const paint = (): void => {
      const finished = records.filter((r) => r.state === 'finished');
      const finishedIds = new Set(finished.map((r) => r.turnId));
      const orphans = records.filter((r) => r.state === 'started' && !finishedIds.has(r.turnId));
      const stalledCount = finished.filter((r) => r.outcome === 'stalled').length + orphans.length;
      const holdsCount = finished.filter((r) => r.steps.some((s) => s.kind === 'hold')).length;
      stats.replaceChildren(
        diagStat('TURNS IN VIEW', String(finished.length), false),
        diagStat('STALLED', String(stalledCount), stalledCount > 0),
        diagStat('HOLDS', String(holdsCount), false),
        diagStat('LOG RECORDS', String(records.length), false),
      );
      type Turn = { rec: TrailRecord; orphan: boolean };
      const turns: Turn[] = [
        ...finished.map((rec) => ({ rec, orphan: false })),
        ...orphans.map((rec) => ({ rec, orphan: true })),
      ].sort((a, b) => b.rec.startedTs - a.rec.startedTs);
      const f = outcomeSel.value;
      const q = search.value.trim().toLowerCase();
      const visible = turns.filter(({ rec, orphan }) => {
        const key = orphan ? 'stalled' : (rec.outcome ?? '');
        if (f !== 'all' && key !== f) return false;
        if (q && !rec.model.toLowerCase().includes(q) && !rec.steps.some((s) => (s.tool ?? '').toLowerCase().includes(q))) return false;
        return true;
      });
      list.replaceChildren();
      if (!visible.length) list.appendChild(h('p', 'muted', records.length ? 'No turns match.' : 'No trail records yet.'));
      for (const t of visible) list.appendChild(diagTurnRow(t.rec, t.orphan));
    };
    const load = async (): Promise<void> => {
      try {
        const res = await host.api.get<{ records: TrailRecord[] }>(`/api/trail?limit=${countSel.value}`);
        records = res.records;
        paint();
      } catch (err) {
        list.replaceChildren(h('p', 'admin-err', `Trail failed: ${err instanceof Error ? err.message : 'unknown'}`));
      }
    };
    outcomeSel.addEventListener('change', paint);
    search.addEventListener('input', paint);
    countSel.addEventListener('change', () => void load());
    refresh.addEventListener('click', () => void load());
    await load();
  }

  function diagStat(label: string, value: string, danger: boolean): El {
    const card = h('div', `admin-stat${danger ? ' danger' : ''}`);
    card.append(h('span', 'admin-stat-value', value), h('span', 'admin-stat-label', label));
    return card;
  }

  function diagTurnRow(r: TrailRecord, orphan: boolean): El {
    const wrap = h('div', 'admin-turn-wrap');
    const badgeInfo = OUTCOME_BADGES[orphan ? 'orphan' : (r.outcome ?? '')] ?? { label: (r.outcome ?? 'UNKNOWN').toUpperCase(), tone: 'warn' };
    const btn = h('button', 'admin-turn') as HTMLButtonElement;
    const badge = h('span', `admin-badge tone-${badgeInfo.tone}`, badgeInfo.label);
    const calls = r.steps.filter((s) => s.kind === 'dispatch').length;
    const meta = orphan
      ? `${fmtTs(r.startedTs)} · no finish record`
      : `${fmtTs(r.startedTs)} · ${fmtDuration(r.endedTs !== null ? r.endedTs - r.startedTs : null)} · ${r.iterations} iteration${r.iterations === 1 ? '' : 's'} · ${calls} tool call${calls === 1 ? '' : 's'} · ${r.tokens != null ? `${r.tokens.toLocaleString('en-US')} total` : 'not reported'}`;
    const main = h('span', 'admin-turn-main');
    main.append(h('span', 'admin-turn-model', r.model), h('span', 'admin-turn-meta', meta));
    btn.append(badge, main);
    const detail = h('div', 'admin-turn-detail');
    detail.hidden = true;
    const steps = r.steps.map((s) => (s.kind === 'hook' ? `hook ${s.module}:${s.hook} ${s.status ?? ''}` : `${s.kind}${s.tool ? ` ${s.tool}` : ''} ${s.status ?? ''}`)).join(' · ');
    detail.append(
      h('p', 'admin-turn-chain', steps || 'No steps recorded.'),
      h('p', 'muted', `session ${r.sessionId} · ⛓ ${r.prefixDigest ?? '—'}`),
    );
    btn.addEventListener('click', () => { detail.hidden = !detail.hidden; });
    wrap.append(btn, detail);
    return wrap;
  }

  return {
    mount(el) {
      live = true;
      body = el.querySelector('#admin-body');
      tabsEl = el.querySelector('#admin-tabs');
      offRefresh = host.events.on('admin.refresh', () => show(currentTab));
      window.addEventListener('hashchange', onHashChange);
      if (tabsEl) {
        tabsEl.setAttribute('role', 'tablist');
        tabsEl.setAttribute('aria-label', 'Admin sections');
        for (const t of TABS) {
          const b = h('button', 'admin-tab') as HTMLButtonElement;
          b.dataset.tab = t.id;
          b.id = `admin-tab-${t.id.toLowerCase()}`;
          b.setAttribute('role', 'tab');
          b.setAttribute('aria-label', t.id);
          b.setAttribute('aria-controls', 'admin-body');
          b.setAttribute('aria-selected', 'false');
          b.tabIndex = -1;
          b.title = t.id;
          b.append(icon(t.icon), h('span', 'tab-label', t.id));
          b.addEventListener('click', () => show(t.id));
          b.addEventListener('keydown', (ev: KeyboardEvent) => {
            const idx = TABS.findIndex((x) => x.id === t.id);
            let next = idx;
            if (ev.key === 'ArrowRight') next = (idx + 1) % TABS.length;
            else if (ev.key === 'ArrowLeft') next = (idx - 1 + TABS.length) % TABS.length;
            else if (ev.key === 'Home') next = 0;
            else if (ev.key === 'End') next = TABS.length - 1;
            else return;
            ev.preventDefault();
            const target = TABS[next];
            show(target.id);
            tabsEl?.querySelector<HTMLButtonElement>(`#admin-tab-${target.id.toLowerCase()}`)?.focus();
          });
          tabsEl.appendChild(b);
        }
      }
      const wanted = tabFromHash();
      show(wanted ?? 'Dashboard');
    },
    unmount() {
      live = false;
      window.removeEventListener('hashchange', onHashChange);
      offRefresh?.();
      offRefresh = null;
      host.shell.clearContext('admin');
      body = null;
      tabsEl = null;
    },
  };
}

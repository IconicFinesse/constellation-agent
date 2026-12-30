import type {
  ModuleHostApi, ModuleStore, ShellAppInfo, ShellCommandInfo, ShellSettingsInfo,
} from 'ca:host';

// Dock behavior (0.109.0): automatic app listing, pin/order preferences
// persisted in versioned module KV, active-app switching, and search over
// apps, Settings pages, and typed commands. Preferences are only written
// when the stored schema is version 1 (unknown future versions are not
// overwritten).

interface DockPrefs { version: 1; pins: string[] }
type SearchResult =
  | { kind: 'app'; id: string; title: string; detail: string; icon: string; app: ShellAppInfo }
  | { kind: 'settings'; id: string; title: string; detail: string; icon: string; settings: ShellSettingsInfo }
  | { kind: 'command'; id: string; title: string; detail: string; icon: string; command: ShellCommandInfo };

const PREFS_KEY = 'preferences';
const MAX_RESULTS = 30;

export function createStore(host: ModuleHostApi): ModuleStore {
  let root: HTMLElement | null = null;
  let itemsHost: HTMLElement | null = null;
  let input: HTMLInputElement | null = null;
  let clearBtn: HTMLButtonElement | null = null;
  let resultsHost: HTMLElement | null = null;
  let customizeBtn: HTMLButtonElement | null = null;
  let customizePanel: HTMLElement | null = null;
  let disposed = false;
  let refreshSeq = 0;
  let apps: ShellAppInfo[] = [];
  let commands: ShellCommandInfo[] = [];
  let settings: ShellSettingsInfo[] = [];
  let activeApp: ShellAppInfo | null = null;
  let prefs: DockPrefs = { version: 1, pins: [] };
  let prefsBlocked = false;
  let prefsWarning = '';
  let results: SearchResult[] = [];
  let selectedResult = -1;
  let unsubscribeActive: (() => void) | null = null;

  const normalizePrefs = (raw: unknown): DockPrefs | null => {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;
    if (obj.version !== 1 || !Array.isArray(obj.pins) || obj.pins.some((x) => typeof x !== 'string')) return null;
    const pins: string[] = [];
    for (const id of obj.pins as string[]) if (!pins.includes(id)) pins.push(id);
    return { version: 1, pins };
  };

  const loadPrefs = async (): Promise<void> => {
    try {
      const raw = await host.storage.get<unknown>(PREFS_KEY);
      if (raw === null) { prefs = { version: 1, pins: [] }; prefsBlocked = false; prefsWarning = ''; return; }
      const next = normalizePrefs(raw);
      if (next) { prefs = next; prefsBlocked = false; prefsWarning = ''; return; }
      prefs = { version: 1, pins: [] };
      prefsBlocked = true;
      prefsWarning = 'Dock preferences use an unsupported or newer schema. Showing defaults without overwriting them.';
    } catch {
      prefs = { version: 1, pins: [] };
      prefsBlocked = true;
      prefsWarning = 'Dock preferences could not be read; changes will not overwrite them until storage is available.';
    }
  };

  const savePrefs = async (): Promise<boolean> => {
    if (prefsBlocked) {
      renderCustomize();
      return false;
    }
    try {
      await host.storage.set(PREFS_KEY, prefs);
      return true;
    } catch (err) {
      host.toast(`Dock preferences not saved: ${err instanceof Error ? err.message : 'storage error'}`, 'error');
      return false;
    }
  };

  const orderedApps = (): { app: ShellAppInfo; pinned: boolean }[] => {
    const byId = new Map(apps.map((a) => [a.id, a]));
    const out: { app: ShellAppInfo; pinned: boolean }[] = [];
    const used = new Set<string>();
    for (const id of prefs.pins) {
      const app = byId.get(id);
      if (app && !used.has(id)) { out.push({ app, pinned: true }); used.add(id); }
    }
    for (const app of apps) if (!used.has(app.id)) out.push({ app, pinned: false });
    return out;
  };

  const renderItems = (): void => {
    if (!itemsHost) return;
    itemsHost.replaceChildren();
    for (const { app, pinned } of orderedApps()) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `os-dock-item${activeApp?.id === app.id ? ' is-active' : ''}${pinned ? ' is-pinned' : ''}`;
      btn.dataset.appId = app.id;
      btn.title = `${app.title}${pinned ? ' · pinned' : ''}`;
      if (activeApp?.id === app.id) btn.setAttribute('aria-current', 'page');
      const icon = document.createElement('x-icon');
      icon.className = 'os-dock-item-icon';
      icon.textContent = app.icon || 'apps';
      const label = document.createElement('span');
      label.className = 'os-dock-item-label';
      label.textContent = app.title;
      btn.append(icon, label);
      if (pinned) {
        const pin = document.createElement('x-icon');
        pin.className = 'os-dock-pin-mark';
        pin.textContent = 'push_pin';
        btn.appendChild(pin);
      }
      btn.addEventListener('click', () => {
        void host.shell.openApp(app.id).then((ok) => {
          if (!ok) host.toast(`Could not open ${app.title}.`, 'error');
        });
      });
      itemsHost.appendChild(btn);
    }
  };

  const renderCustomize = (): void => {
    if (!customizePanel) return;
    customizePanel.replaceChildren();
    const head = document.createElement('div');
    head.className = 'os-dock-customize-head';
    const title = document.createElement('strong');
    title.textContent = 'Pin and order apps';
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'os-dock-customize-close';
    close.textContent = 'Done';
    close.addEventListener('click', () => closeCustomize());
    head.append(title, close);
    customizePanel.appendChild(head);
    if (prefsWarning) {
      const warn = document.createElement('p');
      warn.className = 'os-dock-warning';
      warn.textContent = prefsWarning;
      customizePanel.appendChild(warn);
    }
    const list = document.createElement('div');
    list.className = 'os-dock-customize-list';
    for (const app of apps) {
      const pinned = prefs.pins.includes(app.id);
      const row = document.createElement('div');
      row.className = 'os-dock-customize-row';
      const name = document.createElement('span');
      name.className = 'os-dock-customize-name';
      name.textContent = app.title;
      row.appendChild(name);
      if (pinned) {
        const up = document.createElement('button');
        up.type = 'button';
        up.className = 'os-dock-customize-btn';
        up.textContent = '↑';
        up.title = `Move ${app.title} up`;
        up.disabled = prefs.pins.indexOf(app.id) <= 0;
        up.addEventListener('click', () => { void movePin(app.id, -1); });
        const down = document.createElement('button');
        down.type = 'button';
        down.className = 'os-dock-customize-btn';
        down.textContent = '↓';
        down.title = `Move ${app.title} down`;
        down.disabled = prefs.pins.indexOf(app.id) >= prefs.pins.length - 1;
        down.addEventListener('click', () => { void movePin(app.id, 1); });
        row.append(up, down);
      }
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = `os-dock-customize-btn${pinned ? ' is-pinned' : ''}`;
      toggle.textContent = pinned ? 'Unpin' : 'Pin';
      toggle.addEventListener('click', () => { void togglePin(app.id); });
      row.appendChild(toggle);
      list.appendChild(row);
    }
    customizePanel.appendChild(list);
  };

  const togglePin = async (id: string): Promise<void> => {
    if (prefsBlocked) { renderCustomize(); return; }
    if (prefs.pins.includes(id)) prefs.pins = prefs.pins.filter((x) => x !== id);
    else prefs.pins.push(id);
    prefs = { version: 1, pins: prefs.pins };
    if (await savePrefs()) { renderItems(); renderCustomize(); }
  };

  const movePin = async (id: string, delta: number): Promise<void> => {
    if (prefsBlocked) return;
    const i = prefs.pins.indexOf(id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= prefs.pins.length) return;
    const next = [...prefs.pins];
    [next[i], next[j]] = [next[j], next[i]];
    prefs = { version: 1, pins: next };
    if (await savePrefs()) { renderItems(); renderCustomize(); }
  };

  const openCustomize = (): void => {
    if (!customizePanel) return;
    renderCustomize();
    customizePanel.hidden = false;
    customizeBtn?.setAttribute('aria-expanded', 'true');
  };
  const closeCustomize = (): void => {
    if (customizePanel) customizePanel.hidden = true;
    customizeBtn?.setAttribute('aria-expanded', 'false');
  };

  const matches = (query: string, parts: (string | undefined)[]): boolean =>
    parts.filter(Boolean).join(' ').toLowerCase().includes(query);

  const buildResults = (raw: string): SearchResult[] => {
    const q = raw.trim().toLowerCase();
    if (!q) return [];
    const out: SearchResult[] = [];
    for (const app of apps) {
      if (matches(q, [app.title, app.description])) out.push({ kind: 'app', id: `app:${app.id}`, title: app.title, detail: app.description || 'Application', icon: app.icon, app });
    }
    for (const page of settings) {
      if (matches(q, [page.title, page.description, page.ownerTitle, page.category, ...page.keywords])) {
        out.push({ kind: 'settings', id: `settings:${page.fullId}`, title: page.title, detail: `Settings · ${page.category} · ${page.ownerTitle}`, icon: page.icon || 'settings', settings: page });
      }
    }
    for (const cmd of commands) {
      if (!cmd.visible) continue;
      if (matches(q, [cmd.title, cmd.description, cmd.category, ...cmd.keywords])) {
        out.push({ kind: 'command', id: `command:${cmd.id}`, title: cmd.title, detail: `Command · ${cmd.category}`, icon: cmd.icon || 'chevron_right', command: cmd });
      }
    }
    return out.slice(0, MAX_RESULTS);
  };

  const renderResults = (): void => {
    if (!resultsHost) return;
    resultsHost.replaceChildren();
    if (!input || !input.value.trim()) {
      resultsHost.hidden = true;
      return;
    }
    if (!results.length) {
      const empty = document.createElement('p');
      empty.className = 'os-dock-results-empty';
      empty.textContent = 'No matching apps, Settings pages, or commands.';
      resultsHost.replaceChildren(empty);
      resultsHost.hidden = false;
      return;
    }
    results.forEach((item, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `os-dock-result${idx === selectedResult ? ' is-selected' : ''}`;
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', idx === selectedResult ? 'true' : 'false');
      btn.dataset.resultId = item.id;
      const icon = document.createElement('x-icon');
      icon.className = 'os-dock-result-icon';
      icon.textContent = item.icon || 'apps';
      const copy = document.createElement('span');
      copy.className = 'os-dock-result-copy';
      const title = document.createElement('span');
      title.className = 'os-dock-result-title';
      title.textContent = item.title;
      const detail = document.createElement('span');
      detail.className = 'os-dock-result-detail';
      detail.textContent = item.detail;
      copy.append(title, detail);
      btn.append(icon, copy);
      btn.addEventListener('click', () => { void runResults(item); });
      resultsHost?.appendChild(btn);
    });
    resultsHost.hidden = false;
  };

  const clearSearch = (): void => {
    if (input) input.value = '';
    if (clearBtn) clearBtn.hidden = true;
    results = [];
    selectedResult = -1;
    renderResults();
  };

  const runResults = async (item: SearchResult): Promise<void> => {
    clearSearch();
    closeCustomize();
    if (item.kind === 'app') {
      const ok = await host.shell.openApp(item.app.id);
      if (!ok) host.toast(`Could not open ${item.title}.`, 'error');
    } else if (item.kind === 'settings') {
      const ok = await host.shell.openSettings(item.settings.ownerId, item.settings.id);
      if (!ok) host.toast(`Could not open ${item.title}.`, 'error');
    } else {
      const ok = await host.shell.runCommand(item.command.id);
      if (!ok) host.toast(`Could not run ${item.title}.`, 'error');
    }
  };

  const onSearchInput = (): void => {
    if (!input) return;
    results = buildResults(input.value);
    selectedResult = results.length ? 0 : -1;
    if (clearBtn) clearBtn.hidden = !input.value;
    renderResults();
  };

  const onSearchKey = (ev: KeyboardEvent): void => {
    if (ev.key === 'Escape') { ev.preventDefault(); clearSearch(); closeCustomize(); return; }
    if (!results.length) return;
    if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      selectedResult = (selectedResult + 1) % results.length;
      renderResults();
    } else if (ev.key === 'ArrowUp') {
      ev.preventDefault();
      selectedResult = (selectedResult - 1 + results.length) % results.length;
      renderResults();
    } else if (ev.key === 'Enter' && selectedResult >= 0) {
      ev.preventDefault();
      void runResults(results[selectedResult]);
    }
  };

  const refresh = async (): Promise<void> => {
    const seq = ++refreshSeq;
    try {
      const [nextApps, nextSettings, nextCommands] = await Promise.all([
        host.shell.listApps(), host.shell.listSettings(), host.shell.listCommands(),
      ]);
      if (seq !== refreshSeq || disposed) return;
      apps = nextApps;
      settings = nextSettings;
      commands = nextCommands;
      renderItems();
      if (customizePanel && !customizePanel.hidden) renderCustomize();
      if (input?.value) onSearchInput();
    } catch { /* signed out or offline */ }
  };

  const onOutside = (ev: PointerEvent): void => {
    const target = ev.target as Element | null;
    if (!target || !root) return;
    if (customizePanel && !customizePanel.hidden && !target.closest('.os-dock-customize-panel, .os-dock-customize-toggle')) closeCustomize();
    if (resultsHost && !resultsHost.hidden && !target.closest('.os-dock-search, .os-dock-results')) resultsHost.hidden = true;
  };

  return {
    async mount(el: HTMLElement): Promise<void> {
      root = el;
      disposed = false;
      itemsHost = el.querySelector<HTMLElement>('.os-dock-items');
      input = el.querySelector<HTMLInputElement>('.os-dock-search-input');
      clearBtn = el.querySelector<HTMLButtonElement>('.os-dock-search-clear');
      resultsHost = el.querySelector<HTMLElement>('.os-dock-results');
      customizeBtn = el.querySelector<HTMLButtonElement>('.os-dock-customize-toggle');
      customizePanel = el.querySelector<HTMLElement>('.os-dock-customize-panel');
      await loadPrefs();
      activeApp = host.shell.activeApp();
      unsubscribeActive = host.shell.onActiveApp((app) => { activeApp = app; renderItems(); });
      input?.addEventListener('input', onSearchInput);
      input?.addEventListener('focus', () => { if (input?.value) renderResults(); });
      input?.addEventListener('keydown', onSearchKey);
      clearBtn?.addEventListener('click', () => { clearSearch(); input?.focus(); });
      customizeBtn?.addEventListener('click', () => {
        if (customizePanel && !customizePanel.hidden) closeCustomize();
        else openCustomize();
      });
      document.addEventListener('pointerdown', onOutside);
      window.addEventListener('focus', refresh);
      window.addEventListener('ca:shell-registry-changed', refresh);
      await refresh();
    },
    unmount(): void {
      disposed = true;
      refreshSeq++;
      unsubscribeActive?.();
      unsubscribeActive = null;
      document.removeEventListener('pointerdown', onOutside);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('ca:shell-registry-changed', refresh);
      root = null;
      itemsHost = null;
      input = null;
      clearBtn = null;
      resultsHost = null;
      customizeBtn = null;
      customizePanel = null;
    },
  };
}

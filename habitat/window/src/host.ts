// The window host (Phase 2B Step 3). The shell shrinks to this: load the
// backend's module index, mount a module's view into the stage, compose
// its seams from every module's contributions, load its compiled store
// and hand it the brokered API. The host holds no truth — the index, the
// view files, and every API read come from the backend, every time.
import { api, getToken, getModules, moduleFileText, compiledModuleUrl, moduleRoute, type ModuleInfo } from './api.js';
import { __setCurrentHost } from './host-api.js';
import { renderMarkdown } from './markdown.js';

export interface ShellAppInfo {
  id: string;
  author: string;
  name: string;
  title: string;
  description: string;
  icon: string;
  route: string;
}

export interface SettingsPaneMount {
  mounted: boolean;
  error?: string;
  unmount(): void;
}

export interface SettingsPaneContribution {
  id: string; title: string; description: string; icon: string; order: number; view: string; store: string | null;
  category: string; keywords: string[];
}
export interface ShellCommandAction { kind: 'route' | 'system' | 'event'; route?: string; system?: string; event?: string }
export interface ShellCommandInfo {
  id: string; localId: string; ownerId: string; ownerTitle: string; title: string; description: string;
  icon: string; category: string; order: number; shortcut: string; keywords: string[]; visible: boolean; enabled: boolean;
  action: ShellCommandAction;
}
export interface ShellMenuInfo {
  id: string; localId: string; ownerId: string; ownerTitle: string; title: string; order: number; commands: ShellCommandInfo[];
}
export interface ShellStatusValue { text?: string; tone?: 'info' | 'success' | 'warning' | 'error'; visible?: boolean }
export interface ShellStatusInfo {
  id: string; localId: string; ownerId: string; ownerTitle: string; title: string; description: string; icon: string;
  order: number; visible: boolean; command: ShellCommandInfo | null; value: ShellStatusValue | null;
}
export interface ShellSettingsInfo extends SettingsPaneContribution {
  fullId: string; ownerId: string; ownerTitle: string; ownerIcon: string; route: string;
}
export interface ShellChrome { top: number; bottom: number }
export interface ShellAppOpenOptions { mode?: 'focused' | 'beside' }
export interface ShellContextValue { summary: string; actions?: string[] }
export interface ShellContextProvenance { ownerId: string; ownerTitle: string; contextId: string; providerTitle: string }
export interface ShellContextInfo {
  id: string; contextId: string; ownerId: string; ownerTitle: string; title: string; description: string;
  summary: string; actions: ShellCommandInfo[]; provenance: ShellContextProvenance;
}

/** Explicit typed Space context (Constellation OS Item 4): replaces the
 *  browser-local-only `localStorage['ca2-space']` coordination. The Shell
 *  holds the active Space id, layout mode, focused surface and optional
 *  surface deep-link target; consumers (Agent, Menu Bar) subscribe here.
 *  localStorage remains only a compatibility fallback. */
export interface ShellSpaceContext {
  id: string;
  mode?: 'canvas' | 'focus' | 'tiling';
  focused?: string | null;
  surface?: string | null;
}

/** Context handed to an app store mounted as a Space surface. Each mount
 *  gets its own API object and store instance with a distinct instanceId so
 *  multiple instances can never silently share instance-specific state. */
export interface SurfaceContext {
  spaceId: string;
  instanceId: string;
  owner: string;
  kind: 'app' | 'module-widget' | 'space-native-widget';
  widgetId?: string;
  config?: Record<string, unknown>;
  title?: string;
}

export interface SurfaceMountRequest {
  spaceId: string;
  instanceId: string;
  owner: string;
  kind: 'app' | 'module-widget' | 'space-native-widget';
  widgetId?: string;
  config?: Record<string, unknown>;
  title?: string;
}

export interface SurfaceMount {
  mounted: boolean;
  error?: string;
  unmount(): void;
}

export interface ShellService {
  /** Launcher-visible, loaded applications in stable alphabetical order. */
  listApps(): Promise<ShellAppInfo[]>;
  /** Open a declared application focused (default) or docked beside the
   *  current app in the shell-owned beside pane. */
  openApp(id: string, options?: ShellAppOpenOptions): Promise<boolean>;
  /** Close the shell-owned beside pane, if open. */
  closeBeside(): void;
  /** The app currently shown in the beside pane, if any. */
  besideApp(): ShellAppInfo | null;
  /** Application identity for the currently mounted route, if it is an app. */
  activeApp(): ShellAppInfo | null;
  /** Subscribe to route application identity; returns an unsubscribe function. */
  onActiveApp(handler: (app: ShellAppInfo | null) => void): () => void;
  /** Mount one declared Settings pane using its contributor's own store/API. */
  mountSettingsPane(target: HTMLElement, ownerId: string, paneId: string): Promise<SettingsPaneMount>;
  listCommands(): Promise<ShellCommandInfo[]>;
  runCommand(id: string): Promise<boolean>;
  listMenus(): Promise<ShellMenuInfo[]>;
  listActiveMenus(): Promise<ShellMenuInfo[]>;
  listStatus(): Promise<ShellStatusInfo[]>;
  publishStatus(statusId: string, value: ShellStatusValue): void;
  onStatus(handler: () => void): () => void;
  /** Live context summaries with explicit provenance; unpublished providers disappear. */
  listContexts(): Promise<ShellContextInfo[]>;
  /** Publish/refresh this module's declared context summary and permitted actions. */
  publishContext(contextId: string, value: ShellContextValue): Promise<boolean>;
  /** Clear this module's published context summary (provider unavailable). */
  clearContext(contextId: string): void;
  /** Subscribe to context summary changes; returns the unsubscribe function. */
  onContexts(handler: () => void): () => void;
  listSettings(): Promise<ShellSettingsInfo[]>;
  openSettings(ownerId: string, paneId: string): Promise<boolean>;
  chrome(): ShellChrome;
  spaceOpen(): boolean;
  /** Set the Space-open bar state (explicit shell API, no DOM lookup). */
  setSpaceOpen(open: boolean): void;
  onSpaceOpen(handler: (open: boolean) => void): () => void;
  /** Explicit active Space context (id/mode/focused/surface); null when none. */
  activeSpace(): ShellSpaceContext | null;
  /** Set or clear the active Space context (typed shell state). */
  setActiveSpace(context: ShellSpaceContext | null): void;
  /** Subscribe to active Space context changes. */
  onActiveSpace(handler: (context: ShellSpaceContext | null) => void): () => void;
  /** Mount one full app module as a Space surface using the same brokered
   *  owner API/URLs/CSS as its normal route, with a distinct per-instance
   *  store and SurfaceContext. Validated against loaded apps; no iframes. */
  mountSurface(target: HTMLElement, request: SurfaceMountRequest): Promise<SurfaceMount>;
}

export interface StorageListing { ok: true; path: string; entries: { name: string; dir: boolean; size: number }[] }
export interface StorageRead { ok: true; file: { path: string; content?: string; size?: number; truncated?: boolean; binary?: boolean } }

export interface BrokeredApi {
  get<T = unknown>(path: string): Promise<T>;
  post<T = unknown>(path: string, body?: unknown): Promise<T>;
  del<T = unknown>(path: string): Promise<T>;
  put<T = unknown>(path: string, body?: unknown): Promise<T>;
  download(path: string, filename: string): Promise<void>;
  moduleFile(rel: string): Promise<string>;
  moduleStorage(rel?: string): Promise<StorageListing | StorageRead>;
  modules(): Promise<ModuleInfo[]>;
  stream(path: string, body: unknown, onText: (chunk: string) => void, signal?: AbortSignal): Promise<void>;
}

export interface WidgetSurfaceContext {
  kind: 'desktop-widget' | 'space-widget';
  instanceId: string;
  config: Record<string, unknown>;
  ownerApp: string | null;
}

export interface ModuleHostApi {
  moduleId: string;
  api: BrokeredApi;
  navigate(route: string): void;
  toast(message: string, kind?: 'info' | 'success' | 'error'): void;
  /** Desktop/Space widget instances (0.110.0): fill every [data-tile]
   *  placeholder under root with its owner's ext/widgets/<id>.html
   *  fragment (legacy ext/tiles/<id>.html fallback) and mount any panel
   *  stores the fragments carry. Stale disconnected panel stores are
   *  unmounted first; a failed widget becomes a named failed surface and
   *  never breaks siblings. */
  composeTiles(root: HTMLElement): Promise<void>;
  /** Context for the currently mounted widget instance, when present. */
  widget?: WidgetSurfaceContext;
  /** The one markdown renderer (0.78.0): sentinel-discipline, returns
   *  an element to appendChild — never innerHTML its output yourself.
   *  'widget' is the YAML-widget-body CSS family; default 'message'. */
  markdown: {
    render(text: string, variant?: 'message' | 'widget'): HTMLElement;
  };
  /** Shared UI primitives (0.78.0): toast is the same voice as
   *  host.toast; confirm is a promise-based modal — true only when
   *  the user picks Confirm (Escape / backdrop / Cancel are false). */
  ui: {
    toast(message: string, kind?: 'info' | 'success' | 'error'): void;
    confirm(message: string): Promise<boolean>;
  };
  /** This module's own key-value state (0.78.0), persisted by the
   *  backend under module-data/<author>/<name>/kv/ — a module can
   *  only address its own namespace. Keys: ^[a-z0-9][a-z0-9._-]*$
   *  (≤128 chars); values: any JSON value up to 64 KB serialized.
   *  get resolves null for a missing key. */
  storage: {
    get<T = unknown>(key: string): Promise<T | null>;
    set(key: string, value: unknown): Promise<void>;
    remove(key: string): Promise<void>;
  };
  /** Coordination signals between modules (0.78.0): a thin typed
   *  wrapper over window events. Cross-module names follow
   *  <author>.<module>.<event>; signals carry small details, never
   *  data or state. on() returns the unsubscribe function. */
  events: {
    emit(name: string, detail?: unknown): void;
    on(name: string, handler: (detail: unknown) => void): () => void;
  };
  /** OS shell services (0.108.0): application catalog/routes and typed
   *  Settings-pane hosting. Pane mounts always receive the CONTRIBUTING
   *  module's brokered API, never the host Settings module's. */
  shell: ShellService;
  /** Per-surface-instance context when this store is mounted as a Space
   *  app surface (Item 4); distinct per mount so instances never share
   *  instance-specific state. Undefined for route/seam/Settings mounts. */
  surface?: SurfaceContext;
}

/** The toast stack (Fidelity Pass Step 2; v1's space.visual.showToast as a
 *  host service). One stack per window, created on first use. */
export function showToast(message: string, kind: 'info' | 'success' | 'error' = 'info'): void {
  let stack = document.querySelector('.space-toast-stack');
  if (!stack) {
    stack = document.createElement('div');
    stack.className = 'space-toast-stack';
    document.body.appendChild(stack);
  }
  const t = document.createElement('div');
  t.className = `space-toast ${kind}`;
  t.textContent = message;
  stack.appendChild(t);
  window.setTimeout(() => { t.remove(); }, 4200);
}

/** The host confirm modal (0.78.0): one at a time, promise-based.
 *  Confirm resolves true; Cancel, Escape, and backdrop clicks resolve
 *  false. The message lands via textContent — it is never markup. */
export function confirmDialog(message: string): Promise<boolean> {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'host-confirm-overlay';
    const card = document.createElement('div');
    card.className = 'host-confirm-card';
    const text = document.createElement('p');
    text.className = 'host-confirm-message';
    text.textContent = message;
    const actions = document.createElement('div');
    actions.className = 'host-confirm-actions';
    const cancel = document.createElement('button');
    cancel.textContent = 'Cancel';
    const ok = document.createElement('button');
    ok.className = 'host-confirm-ok';
    ok.textContent = 'Confirm';
    actions.append(cancel, ok);
    card.append(text, actions);
    overlay.appendChild(card);
    document.body.appendChild(overlay);
    let settled = false;
    const done = (v: boolean) => {
      if (settled) return;
      settled = true;
      document.removeEventListener('keydown', onKey, true);
      overlay.remove();
      resolve(v);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); done(false); }
      if (e.key === 'Enter') { e.preventDefault(); done(true); }
    };
    document.addEventListener('keydown', onKey, true);
    overlay.addEventListener('pointerdown', (e) => { if (e.target === overlay) done(false); });
    cancel.addEventListener('click', () => done(false));
    ok.addEventListener('click', () => done(true));
    ok.focus();
  });
}

export interface ModuleStore {
  mount(el: HTMLElement): void | Promise<void>;
  unmount?(): void;
}

export class WindowHost {
  private store: ModuleStore | null = null;
  private panelStores: { root: HTMLElement; store: ModuleStore }[] = [];
  private cssLoaded = new Set<string>();
  private styleEl: HTMLStyleElement | null = null;
  private mountedId: string | null = null;
  private activeAppInfo: ShellAppInfo | null = null;
  private activeAppListeners = new Set<(app: ShellAppInfo | null) => void>();
  private statusValues = new Map<string, ShellStatusValue>();
  private statusListeners = new Set<() => void>();
  private contextValues = new Map<string, { summary: string; actions: string[] }>();
  private contextListeners = new Set<() => void>();
  private besideEl: HTMLElement | null = null;
  private besideHandle: { store: ModuleStore | null; styleEl: HTMLStyleElement | null; id: string; info: ModuleInfo } | null = null;
  private besideInfo: ShellAppInfo | null = null;
  private besideListeners = new Set<(app: ShellAppInfo | null) => void>();
  private besideOpenSeq = 0;
  private shellIntentTimer: number | null = null;
  private shellIntentSince = 0;
  private spaceOpenState = false;
  private spaceOpenListeners = new Set<(open: boolean) => void>();
  private spaceContext: ShellSpaceContext | null = null;
  private spaceContextListeners = new Set<(context: ShellSpaceContext | null) => void>();
  private chromeTopEl: HTMLElement | null = null;
  private chromeBottomEl: HTMLElement | null = null;

  constructor(private stage: HTMLElement) {}

  setChromeElements(top: HTMLElement | null, bottom: HTMLElement | null): void {
    this.chromeTopEl = top;
    this.chromeBottomEl = bottom;
  }

  get currentModule(): string | null { return this.mountedId; }

  unmount(): void {
    try { this.store?.unmount?.(); } catch { /* a store's unmount never breaks the host */ }
    // Panel stores are scoped by the root they were composed into:
    // stage panels die with the stage, but shell-lifetime fragments
    // (the header's bar_start cluster, the menu panel) keep their
    // stores across navigations — unmounting them here killed the
    // welcome toggle and the space header on the first route change.
    this.panelStores = this.panelStores.filter(({ root, store }) => {
      if (root === this.stage || this.stage.contains(root)) {
        try { store.unmount?.(); } catch { /* isolated */ }
        return false;
      }
      return true;
    });
    const leaving = this.mountedId;
    this.store = null;
    this.mountedId = null;
    if (leaving) this.clearContextsForOwner(leaving);
    this.setActiveApp(null);
    this.styleEl?.remove();
    this.styleEl = null;
    this.stage.innerHTML = '';
    __setCurrentHost(null);
  }

  async mount(author: string, name: string): Promise<void> {
    this.unmount();
    const handle = await this.mountInto(this.stage, author, name);
    if (handle) {
      this.store = handle.store;
      this.styleEl = handle.styleEl;
      this.mountedId = handle.id;
      this.setActiveApp(handle.info.shell?.application ? this.appFromInfo(handle.info) : null);
    }
  }

  private appFromInfo(info: ModuleInfo): ShellAppInfo {
    return {
      id: info.id, author: info.author, name: info.name,
      title: info.title, description: info.description, icon: info.icon,
      route: moduleRoute(info.author, info.name),
    };
  }

  private setActiveApp(app: ShellAppInfo | null): void {
    if (this.activeAppInfo?.id === app?.id) return;
    this.activeAppInfo = app;
    for (const handler of [...this.activeAppListeners]) {
      try { handler(app); } catch { /* one listener never breaks the shell */ }
    }
  }

  async listApps(): Promise<ShellAppInfo[]> {
    const { modules } = await getModules();
    return modules
      .filter((m) => m.status === 'loaded' && m.shell?.application && m.shell?.launcher)
      .map((m) => this.appFromInfo(m))
      .sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }) || a.id.localeCompare(b.id));
  }

  async openApp(id: string, options: ShellAppOpenOptions = {}): Promise<boolean> {
    const { modules } = await getModules();
    const info = modules.find((m) => m.id === id && m.status === 'loaded' && m.shell?.application);
    if (!info) return false;
    if (options.mode === 'beside') return this.openBeside(info);
    const route = moduleRoute(info.author, info.name);
    if (location.hash !== route) location.hash = route;
    return true;
  }

  activeApp(): ShellAppInfo | null { return this.activeAppInfo; }

  besideApp(): ShellAppInfo | null { return this.besideInfo ? { ...this.besideInfo } : null; }

  /** Shell-owned docked beside pane (Item 5). It mounts the app's normal
   *  view with its own store/API but never mutates the route or layout and
   *  never reaches into the neighboring app's DOM or state. */
  private async openBeside(info: ModuleInfo): Promise<boolean> {
    this.closeBeside();
    const seq = this.besideOpenSeq;
    const wrap = document.createElement('aside');
    wrap.className = 'shell-beside';
    wrap.setAttribute('role', 'complementary');
    const head = document.createElement('div');
    head.className = 'shell-beside-head';
    const title = document.createElement('span');
    title.textContent = info.title;
    const close = document.createElement('button');
    close.className = 'shell-beside-close';
    close.type = 'button';
    close.textContent = '✕';
    close.setAttribute('aria-label', 'Close beside pane');
    close.addEventListener('click', () => this.closeBeside());
    head.append(title, close);
    const bodyEl = document.createElement('div');
    bodyEl.className = 'shell-beside-body';
    wrap.append(head, bodyEl);
    document.body.appendChild(wrap);
    try {
      const handle = await this.mountInto(bodyEl, info.author, info.name, 'view.html', {
        globalCss: true,
        composeSeams: false,
      });
      if (!handle) { wrap.remove(); return false; }
      if (seq !== this.besideOpenSeq) {
        try { handle.store?.unmount?.(); } catch { /* isolated */ }
        handle.styleEl?.remove();
        wrap.remove();
        return false;
      }
      this.besideEl = wrap;
      this.besideHandle = handle;
      this.besideInfo = this.appFromInfo(info);
      title.textContent = info.title;
      for (const handler of [...this.besideListeners]) {
        try { handler(this.besideInfo); } catch { /* isolated */ }
      }
      return true;
    } catch (err) {
      try { this.retirePanelStores(bodyEl); } catch { /* isolated */ }
      wrap.remove();
      if (seq !== this.besideOpenSeq) return false;
      showToast(`Could not open ${info.title} beside the current app: ${err instanceof Error ? err.message.split('\n')[0] : 'error'}`, 'error');
      return false;
    }
  }

  closeBeside(): void {
    this.besideOpenSeq += 1;
    if (!this.besideEl && !this.besideHandle) return;
    const owner = this.besideInfo?.id ?? null;
    try { this.besideHandle?.store?.unmount?.(); } catch { /* isolated */ }
    this.besideHandle?.styleEl?.remove();
    this.besideHandle = null;
    this.besideEl?.remove();
    this.besideEl = null;
    this.besideInfo = null;
    if (owner && owner !== this.mountedId) this.clearContextsForOwner(owner);
    for (const handler of [...this.besideListeners]) {
      try { handler(null); } catch { /* isolated */ }
    }
  }

  onBesideApp(handler: (app: ShellAppInfo | null) => void): () => void {
    this.besideListeners.add(handler);
    return () => { this.besideListeners.delete(handler); };
  }

  /** Poll the backend's in-memory shell intent queue (Item 5): Agent tool
   *  open/run-command requests land in the connected window through the same
   *  validated openApp/runCommand paths pointer actions use. */
  startShellIntents(): void {
    if (this.shellIntentTimer !== null) return;
    const poll = async (): Promise<void> => {
      if (!getToken()) return;
      try {
        const res = await api<{ ok: true; seq: number; intents: { seq: number; kind: string; app?: string; mode?: string; commandId?: string }[] }>(`/api/shell/intents?since=${this.shellIntentSince}`);
        for (const intent of res.intents) {
          this.shellIntentSince = Math.max(this.shellIntentSince, intent.seq);
          if (intent.kind === 'open-app' && intent.app) {
            await this.openApp(intent.app, { mode: intent.mode === 'beside' ? 'beside' : 'focused' });
          } else if (intent.kind === 'run-command' && intent.commandId) {
            await this.runCommand(intent.commandId);
          }
        }
      } catch { /* signed out/offline */ }
    };
    this.shellIntentTimer = window.setInterval(() => { void poll(); }, 1500);
    void poll();
  }

  onActiveApp(handler: (app: ShellAppInfo | null) => void): () => void {
    this.activeAppListeners.add(handler);
    return () => { this.activeAppListeners.delete(handler); };
  }

  private commandsFor(modules: ModuleInfo[], allow: (m: ModuleInfo) => boolean = () => true): ShellCommandInfo[] {
    const out: ShellCommandInfo[] = [];
    for (const m of modules) {
      if (m.status !== 'loaded' || !m.shell || !allow(m)) continue;
      for (const cmd of m.shell.commands ?? []) {
        out.push({
          ...cmd, id: `${m.id}:${cmd.id}`, localId: cmd.id, ownerId: m.id, ownerTitle: m.title,
        });
      }
    }
    return out.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }) || a.id.localeCompare(b.id));
  }

  async listCommands(): Promise<ShellCommandInfo[]> {
    const { modules } = await getModules();
    return this.commandsFor(modules);
  }

  async runCommand(id: string): Promise<boolean> {
    const cmd = (await this.listCommands()).find((c) => c.id === id);
    if (!cmd || !cmd.enabled) return false;
    const action = cmd.action;
    if (action.kind === 'route' && action.route) { location.hash = action.route; return true; }
    if (action.kind === 'system') {
      if (action.system === 'about') { window.dispatchEvent(new CustomEvent('ca:shell-about')); return true; }
      if (action.system === 'sign-out') { document.dispatchEvent(new CustomEvent('ca:sign-out')); return true; }
      return false;
    }
    if (action.kind === 'event' && action.event) {
      window.dispatchEvent(new CustomEvent(action.event, { detail: { commandId: id, ownerId: cmd.ownerId } }));
      return true;
    }
    return false;
  }

  private menusFor(modules: ModuleInfo[], allow: (m: ModuleInfo) => boolean = () => true): ShellMenuInfo[] {
    const out: ShellMenuInfo[] = [];
    for (const m of modules) {
      if (m.status !== 'loaded' || !m.shell || !allow(m)) continue;
      const commands = this.commandsFor([m]);
      const byLocal = new Map(commands.map((c) => [c.localId, c]));
      for (const menu of m.shell.menus ?? []) {
        const resolved = menu.commands.map((ref) => byLocal.get(ref)).filter((c): c is ShellCommandInfo => !!c);
        out.push({
          id: `${m.id}:${menu.id}`, localId: menu.id, ownerId: m.id, ownerTitle: m.title,
          title: menu.title, order: menu.order, commands: resolved,
        });
      }
    }
    return out.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }) || a.id.localeCompare(b.id));
  }

  async listMenus(): Promise<ShellMenuInfo[]> {
    const { modules } = await getModules();
    return this.menusFor(modules);
  }

  async listActiveMenus(): Promise<ShellMenuInfo[]> {
    const ownerId = this.activeAppInfo?.id;
    if (!ownerId) return [];
    const { modules } = await getModules();
    return this.menusFor(modules, (m) => m.id === ownerId);
  }

  async listStatus(): Promise<ShellStatusInfo[]> {
    const { modules } = await getModules();
    const out: ShellStatusInfo[] = [];
    for (const m of modules) {
      if (m.status !== 'loaded' || !m.shell) continue;
      const commands = this.commandsFor([m]);
      const byLocal = new Map(commands.map((c) => [c.localId, c]));
      for (const st of m.shell.status ?? []) {
        const id = `${m.id}:${st.id}`;
        const value = this.statusValues.get(id) ?? null;
        out.push({
          ...st, id, localId: st.id, ownerId: m.id, ownerTitle: m.title,
          visible: value?.visible ?? st.visible,
          command: st.command ? byLocal.get(st.command) ?? null : null,
          value,
        });
      }
    }
    return out.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }) || a.id.localeCompare(b.id));
  }

  publishStatus(ownerId: string, statusId: string, value: ShellStatusValue): void {
    const clean: ShellStatusValue = {};
    if (typeof value.text === 'string') clean.text = value.text.slice(0, 80);
    if (value.tone === 'info' || value.tone === 'success' || value.tone === 'warning' || value.tone === 'error') clean.tone = value.tone;
    if (typeof value.visible === 'boolean') clean.visible = value.visible;
    const id = `${ownerId}:${statusId}`;
    void getModules().then(({ modules }) => {
      const owner = modules.find((m) => m.id === ownerId && m.status === 'loaded' && m.shell);
      if (!owner || !(owner.shell!.status ?? []).some((s) => s.id === statusId)) return;
      const prev = this.statusValues.get(id) ?? {};
      this.statusValues.set(id, { ...prev, ...clean });
      for (const handler of [...this.statusListeners]) {
        try { handler(); } catch { /* isolated */ }
      }
    }).catch(() => { /* signed out/offline */ });
  }

  onStatus(handler: () => void): () => void {
    this.statusListeners.add(handler);
    return () => { this.statusListeners.delete(handler); };
  }

  private notifyContexts(): void {
    for (const handler of [...this.contextListeners]) {
      try { handler(); } catch { /* isolated */ }
    }
  }

  async listContexts(): Promise<ShellContextInfo[]> {
    const { modules } = await getModules();
    const out: ShellContextInfo[] = [];
    for (const m of modules) {
      if (m.status !== 'loaded' || !m.shell) continue;
      const commands = this.commandsFor([m]);
      const byLocal = new Map(commands.map((c) => [c.localId, c]));
      for (const ctx of m.shell.context ?? []) {
        const key = `${m.id}:${ctx.id}`;
        const live = this.contextValues.get(key);
        if (!live || !live.summary) continue;
        const allowed = new Set(ctx.commands);
        const actions = live.actions.filter((ref) => allowed.has(ref)).map((ref) => byLocal.get(ref)).filter((c): c is ShellCommandInfo => !!c);
        out.push({
          id: key, contextId: ctx.id, ownerId: m.id, ownerTitle: m.title,
          title: ctx.title, description: ctx.description, summary: live.summary, actions,
          provenance: { ownerId: m.id, ownerTitle: m.title, contextId: ctx.id, providerTitle: ctx.title },
        });
      }
    }
    return out.sort((a, b) => a.ownerTitle.localeCompare(b.ownerTitle, undefined, { sensitivity: 'base' }) || a.contextId.localeCompare(b.contextId));
  }

  async publishContext(ownerId: string, contextId: string, value: ShellContextValue): Promise<boolean> {
    if (!value || typeof value.summary !== 'string') return false;
    const summary = value.summary.trim().slice(0, 500);
    if (!summary) return false;
    const { modules } = await getModules().catch(() => ({ modules: [] as ModuleInfo[] }));
    const owner = modules.find((m) => m.id === ownerId && m.status === 'loaded' && m.shell);
    const declared = owner?.shell?.context?.find((c) => c.id === contextId);
    if (!owner || !declared) return false;
    const allowed = new Set(declared.commands);
    const actions = value.actions === undefined ? [] : Array.isArray(value.actions) ? value.actions.filter((x): x is string => typeof x === 'string') : null;
    if (actions === null || actions.some((ref) => !allowed.has(ref))) return false;
    this.contextValues.set(`${ownerId}:${contextId}`, { summary, actions: [...new Set(actions)] });
    this.notifyContexts();
    return true;
  }

  clearContext(ownerId: string, contextId: string): void {
    const key = `${ownerId}:${contextId}`;
    if (this.contextValues.delete(key)) this.notifyContexts();
  }

  private clearContextsForOwner(ownerId: string): void {
    let changed = false;
    for (const key of [...this.contextValues.keys()]) {
      if (key.startsWith(`${ownerId}:`)) { this.contextValues.delete(key); changed = true; }
    }
    if (changed) this.notifyContexts();
  }

  onContexts(handler: () => void): () => void {
    this.contextListeners.add(handler);
    return () => { this.contextListeners.delete(handler); };
  }

  async listSettings(): Promise<ShellSettingsInfo[]> {
    const { modules } = await getModules();
    const out: ShellSettingsInfo[] = [];
    for (const m of modules) {
      if (m.status !== 'loaded' || !m.shell) continue;
      for (const pane of m.shell.settings ?? []) {
        const fullId = `${m.id}:${pane.id}`;
        out.push({
          ...pane, fullId, ownerId: m.id, ownerTitle: m.title, ownerIcon: m.icon,
          route: `#/m/_core/settings?page=${encodeURIComponent(fullId)}`,
        });
      }
    }
    return out.sort((a, b) =>
      a.category.localeCompare(b.category, undefined, { sensitivity: 'base' })
      || a.order - b.order
      || a.title.localeCompare(b.title, undefined, { sensitivity: 'base' })
      || a.fullId.localeCompare(b.fullId));
  }

  async openSettings(ownerId: string, paneId: string): Promise<boolean> {
    const pane = (await this.listSettings()).find((p) => p.ownerId === ownerId && p.id === paneId);
    if (!pane) return false;
    location.hash = pane.route;
    return true;
  }

  chrome(): ShellChrome {
    const topRect = this.chromeTopEl?.getBoundingClientRect();
    const bottomRect = this.chromeBottomEl?.getBoundingClientRect();
    const top = topRect ? Math.max(0, Math.round(topRect.bottom)) : 0;
    const bottom = bottomRect && bottomRect.height > 0 && bottomRect.top < window.innerHeight
      ? Math.max(0, Math.round(window.innerHeight - bottomRect.top))
      : 0;
    return { top, bottom };
  }

  spaceOpen(): boolean { return this.spaceOpenState || this.spaceContext !== null; }

  setSpaceOpen(open: boolean): void {
    if (open) {
      if (!this.spaceOpenState) {
        this.spaceOpenState = true;
        for (const handler of [...this.spaceOpenListeners]) {
          try { handler(true); } catch { /* isolated */ }
        }
      }
      return;
    }
    this.spaceContext = null;
    if (!this.spaceOpenState) return;
    this.spaceOpenState = false;
    for (const handler of [...this.spaceOpenListeners]) {
      try { handler(false); } catch { /* isolated */ }
    }
    for (const handler of [...this.spaceContextListeners]) {
      try { handler(null); } catch { /* isolated */ }
    }
  }

  onSpaceOpen(handler: (open: boolean) => void): () => void {
    this.spaceOpenListeners.add(handler);
    return () => { this.spaceOpenListeners.delete(handler); };
  }

  activeSpace(): ShellSpaceContext | null {
    return this.spaceContext ? { ...this.spaceContext } : null;
  }

  setActiveSpace(context: ShellSpaceContext | null): void {
    const clean: ShellSpaceContext | null = context && typeof context.id === 'string' && context.id
      ? {
        id: context.id,
        ...(context.mode === 'canvas' || context.mode === 'focus' || context.mode === 'tiling' ? { mode: context.mode } : {}),
        ...(context.focused !== undefined ? { focused: context.focused } : {}),
        ...(context.surface !== undefined ? { surface: context.surface } : {}),
      }
      : null;
    const prev = this.spaceContext;
    const same = prev === null ? clean === null : clean !== null && prev.id === clean.id && prev.mode === clean.mode
      && prev.focused === clean.focused && prev.surface === clean.surface;
    this.spaceContext = clean;
    const openNow = clean !== null;
    if (openNow !== this.spaceOpenState) {
      this.spaceOpenState = openNow;
      for (const handler of [...this.spaceOpenListeners]) {
        try { handler(openNow); } catch { /* isolated */ }
      }
    }
    if (!same) {
      for (const handler of [...this.spaceContextListeners]) {
        try { handler(clean); } catch { /* isolated */ }
      }
    }
  }

  onActiveSpace(handler: (context: ShellSpaceContext | null) => void): () => void {
    this.spaceContextListeners.add(handler);
    return () => { this.spaceContextListeners.delete(handler); };
  }

  /** Mount one loaded application module as a Space app surface. Validation
   *  is strict (loaded, application with a routed view); mounting uses the
   *  same view/CSS/brokered owner API as the app's route with a fresh store
   *  and a per-instance SurfaceContext. */
  async mountSurface(target: HTMLElement, request: SurfaceMountRequest): Promise<SurfaceMount> {
    if (!request || typeof request !== 'object' || typeof request.owner !== 'string' || !/^[a-z0-9_-]+\/[a-z0-9_-]+$/.test(request.owner)) {
      return { mounted: false, error: 'surface owner is invalid', unmount() {} };
    }
    if (typeof request.instanceId !== 'string' || !/^[a-z0-9][a-z0-9-_]*$/.test(request.instanceId)) {
      return { mounted: false, error: 'surface instance id is invalid', unmount() {} };
    }
    const { modules } = await getModules().catch(() => ({ modules: [] as ModuleInfo[] }));
    const info = modules.find((m) => m.id === request.owner && m.status === 'loaded');
    if (!info || !info.shell?.application || !info.hasView) {
      return { mounted: false, error: `surface app is not a loaded application: ${request.owner}`, unmount() {} };
    }
    const surface: SurfaceContext = {
      spaceId: request.spaceId,
      instanceId: request.instanceId,
      owner: request.owner,
      kind: request.kind,
      ...(request.widgetId ? { widgetId: request.widgetId } : {}),
      ...(request.config ? { config: request.config } : {}),
      ...(request.title ? { title: request.title } : {}),
    };
    try {
      const handle = await this.mountInto(target, info.author, info.name, 'view.html', {
        globalCss: true,
        composeSeams: false,
        surface,
      });
      if (!handle) return { mounted: false, error: 'The surface could not be mounted.', unmount() {} };
      let disposed = false;
      return {
        mounted: true,
        unmount: () => {
          if (disposed) return;
          disposed = true;
          try { handle.store?.unmount?.(); } catch { /* isolated */ }
          this.retirePanelStores(target);
          target.replaceChildren();
        },
      };
    } catch (err) {
      try { this.retirePanelStores(target); } catch { /* isolated */ }
      target.replaceChildren();
      return { mounted: false, error: err instanceof Error ? err.message.split('\n')[0] : 'surface mount failed', unmount() {} };
    }
  }

  /** Mount a Settings pane declared by another module. Rejects undeclared
   *  panes; the pane's compiled store runs with the contributor's own host
   *  API. A failure is isolated to that pane and returned to Settings. */
  async mountSettingsPane(target: HTMLElement, ownerId: string, paneId: string): Promise<SettingsPaneMount> {
    const { modules } = await getModules().catch(() => ({ modules: [] as ModuleInfo[] }));
    const info = modules.find((m) => m.id === ownerId);
    const pane = info?.shell?.settings?.find((p) => p.id === paneId);
    if (!info || info.status !== 'loaded' || !pane) {
      return { mounted: false, error: 'This settings pane is not declared by a loaded module.', unmount() {} };
    }
    try {
      const handle = await this.mountInto(target, info.author, info.name, pane.view, {
        storeFile: pane.store ? pane.store.replace(/\.ts$/, '.js') : null,
        globalCss: true,
      });
      if (!handle) return { mounted: false, error: 'The settings pane could not be mounted.', unmount() {} };
      let disposed = false;
      return {
        mounted: true,
        unmount: () => {
          if (disposed) return;
          disposed = true;
          try { handle.store?.unmount?.(); } catch { /* isolated */ }
          this.retirePanelStores(target);
          target.replaceChildren();
        },
      };
    } catch (err) {
      try { this.retirePanelStores(target); } catch { /* isolated */ }
      target.replaceChildren();
      return { mounted: false, error: err instanceof Error ? err.message.split('\n')[0] : 'settings pane failed', unmount() {} };
    }
  }

  private retirePanelStores(root: HTMLElement): void {
    this.panelStores = this.panelStores.filter(({ root: panelRoot, store }) => {
      if (panelRoot === root || root.contains(panelRoot)) {
        try { store.unmount?.(); } catch { /* isolated */ }
        return false;
      }
      return true;
    });
  }

  /** The shared mount sequence, used by the stage, overlay and Settings
   *  pane host: fetch view, apply module CSS, compose seams, run store. */
  private async mountInto(
    target: HTMLElement,
    author: string,
    name: string,
    viewFile = 'view.html',
    opts: { storeFile?: string | null; globalCss?: boolean; composeSeams?: boolean; surface?: SurfaceContext } = {},
  ): Promise<{ store: ModuleStore | null; styleEl: HTMLStyleElement | null; id: string; info: ModuleInfo } | null> {
    const { modules } = await getModules();
    const info = modules.find((m) => m.author === author && m.name === name);
    if (!info) { target.innerHTML = `<p class="muted">Module ${author}/${name} not found.</p>`; return null; }
    if (info.status !== 'loaded') {
      target.innerHTML = `<p class="muted">Module ${info.title} is ${info.status}${info.loadError ? `: ${info.loadError}` : ''}</p>`;
      return null;
    }
    if (viewFile === 'view.html' && !info.hasView) { target.innerHTML = `<p class="muted">${info.title} has no view.</p>`; return null; }

    const viewHtml = await moduleFileText(author, name, viewFile).catch(() => '');
    target.innerHTML = viewHtml;

    // Module stylesheet: global by design (v1's rule — modules behave).
    // Settings panes load the contributor sheet once; page mounts keep
    // their per-route style element so navigation removes it.
    let styleEl: HTMLStyleElement | null = null;
    if (opts.globalCss) {
      await this.ensureModuleCss(info);
    } else {
      const css = await moduleFileText(author, name, 'style.css').catch(() => '');
      if (css) {
        styleEl = document.createElement('style');
        styleEl.dataset.module = info.id;
        styleEl.textContent = css;
        document.head.appendChild(styleEl);
      }
    }

    if (opts.composeSeams !== false) await this.composeSeamsIn(target, modules);

    let store: ModuleStore | null = null;
    const storeFile = opts.storeFile !== undefined ? opts.storeFile : (info.hasStore ? info.storeFile : null);
    if (storeFile) {
      const hostApi = this.makeHostApi(info, undefined, opts.surface);
      __setCurrentHost(hostApi);
      const mod = (await import(/* @vite-ignore */ compiledModuleUrl(author, name, storeFile))) as { createStore?: (h: ModuleHostApi) => ModuleStore };
      if (typeof mod.createStore !== 'function') throw new Error(`${info.id}: store has no createStore export`);
      store = mod.createStore(hostApi);
      try {
        await store.mount(target);
      } catch (err) {
        try { store.unmount?.(); } catch { /* isolated */ }
        throw err;
      }
    }
    return { store, styleEl, id: info.id, info };
  }

  /* ---- the overlay mount (Step 8): one module, second citizenship ---- */

  private overlayEl: HTMLElement | null = null;
  private overlayHandle: { store: ModuleStore | null; styleEl: HTMLStyleElement | null; id: string; info: ModuleInfo } | null = null;

  get overlayOpen(): boolean { return this.overlayEl !== null; }

  async toggleOverlay(author: string, name: string): Promise<void> {
    if (this.overlayEl) { this.closeOverlay(); return; }
    await this.openOverlay(author, name);
  }

  async openOverlay(author: string, name: string): Promise<void> {
    if (this.overlayEl) this.closeOverlay();
    const wrap = document.createElement('div');
    wrap.className = 'module-overlay';
    const head = document.createElement('div');
    head.className = 'module-overlay-head';
    const title = document.createElement('span');
    title.textContent = `${author}/${name}`;
    const close = document.createElement('button');
    close.className = 'module-overlay-close';
    close.textContent = '✕';
    close.addEventListener('click', () => this.closeOverlay());
    head.append(title, close);
    const bodyEl = document.createElement('div');
    bodyEl.className = 'module-overlay-body';
    wrap.append(head, bodyEl);
    document.body.appendChild(wrap);
    this.overlayEl = wrap;
    this.wireDrag(wrap, head);
    this.overlayHandle = await this.mountInto(bodyEl, author, name);
    if (this.overlayHandle) title.textContent = this.overlayHandle.id;
  }

  closeOverlay(): void {
    try { this.overlayHandle?.store?.unmount?.(); } catch { /* isolated */ }
    this.overlayHandle?.styleEl?.remove();
    this.overlayHandle = null;
    this.overlayEl?.remove();
    this.overlayEl = null;
  }

  /* ---- the citizen mount (Fidelity Pass Step 3) ----
     A module declaring the `citizen` surface (and a `citizenView` in its
     manifest) is not a window: it is a floating citizen of the whole app
     (v1's onscreen agent). The host gives it a bare full-viewport root —
     no header, no close button, no chrome — and the module renders its
     own body (avatar, panels, placement) inside it. Singleton: mounting
     twice is a no-op; the citizen owns its own visibility. */

  private citizenEl: HTMLElement | null = null;
  private citizenHandle: { store: ModuleStore | null; styleEl: HTMLStyleElement | null; id: string; info: ModuleInfo } | null = null;

  get citizenMounted(): boolean { return this.citizenEl !== null; }

  async mountCitizen(author: string, name: string): Promise<void> {
    if (this.citizenEl) return;
    const { modules } = await getModules();
    const info = modules.find((m) => m.author === author && m.name === name);
    if (!info?.citizenView) return;
    const root = document.createElement('div');
    root.className = 'citizen-root';
    document.body.appendChild(root);
    this.citizenEl = root;
    this.citizenHandle = await this.mountInto(root, author, name, info.citizenView);
    if (!this.citizenHandle) { root.remove(); this.citizenEl = null; }
  }

  /** Drag by the header (desktop only — on phone widths the overlay is a
   *  full-screen sheet and CSS pins it; the drag simply has nowhere to go). */
  private wireDrag(wrap: HTMLElement, head: HTMLElement): void {
    let startX = 0; let startY = 0; let origX = 0; let origY = 0; let dragging = false;
    head.addEventListener('pointerdown', (ev) => {
      if ((ev.target as HTMLElement).closest('button')) return;
      if (window.innerWidth <= 640) return;
      dragging = true;
      const rect = wrap.getBoundingClientRect();
      startX = ev.clientX; startY = ev.clientY; origX = rect.left; origY = rect.top;
      wrap.style.left = `${rect.left}px`; wrap.style.top = `${rect.top}px`;
      wrap.style.right = 'auto'; wrap.style.bottom = 'auto';
      head.setPointerCapture(ev.pointerId);
    });
    head.addEventListener('pointermove', (ev) => {
      if (!dragging) return;
      wrap.style.left = `${origX + (ev.clientX - startX)}px`;
      wrap.style.top = `${origY + (ev.clientY - startY)}px`;
    });
    head.addEventListener('pointerup', () => { dragging = false; });
  }

  /** Compose seam contributions into an arbitrary root (the shell's frame
   *  uses this for its menu seam; module mounts use it for the stage). */
  async composeInto(root: HTMLElement): Promise<void> {
    const { modules } = await getModules().catch(() => ({ modules: [] as ModuleInfo[] }));
    await this.composeSeamsIn(root, modules);
  }

  /** Fill every <x-extension seam="..."> slot under root with the
   *  contributions of all modules, sorted by each fragment root's
   *  data-order (v1's rule). Fragments may open further slots; compose
   *  until settled, with a depth cap so a looping module can't spin. */
  private async composeSeams(modules: ModuleInfo[]): Promise<void> {
    await this.composeSeamsIn(this.stage, modules);
  }

  private async composeSeamsIn(root: HTMLElement, modules: ModuleInfo[]): Promise<void> {
    for (let round = 0; round < 4; round++) {
      const slots = [...root.querySelectorAll('x-extension')].filter((s) => !s.hasAttribute('data-composed'));
      if (!slots.length) break;
      for (const slot of slots) {
        slot.setAttribute('data-composed', '1');
        const seam = slot.getAttribute('seam');
        if (!seam) continue;
        const contribs = modules.flatMap((m) => m.contributions.filter((c) => c.seam === seam).map((c) => ({ module: m, path: c.path })));
        const fragments: { order: number; nodes: Node[]; moduleId: string }[] = [];
        for (const c of contribs) {
          await this.ensureModuleCss(c.module);
          const html = await moduleFileText(c.module.author, c.module.name, c.path).catch(() => '');
          if (!html) continue;
          const doc = new DOMParser().parseFromString(html, 'text/html');
          const rootEl = doc.body.firstElementChild;
          const order = rootEl ? Number(rootEl.getAttribute('data-order') ?? 0) || 0 : 0;
          fragments.push({ order, nodes: [...doc.body.childNodes].map((n) => document.importNode(n, true)), moduleId: c.module.id });
        }
        fragments.sort((a, b) => a.order - b.order);
        for (const f of fragments) {
          for (const n of f.nodes) {
            if (n instanceof HTMLElement && !n.hasAttribute('data-module')) n.setAttribute('data-module', f.moduleId);
            slot.appendChild(n);
          }
        }
      }
    }
    await this.mountPanelStores(root, modules);
  }

  /** Desktop/Space widgets (0.110.0; formerly dashboard tiles): a
   *  placeholder element carrying data-tile="<author>/<name>:<widgetId>"
   *  gets the owning module's ext/widgets/<widgetId>.html fragment
   *  imported into it (legacy ext/tiles fallback for older private
   *  modules; data-module set on the fragment root, the contributor's CSS
   *  ensured), then panel stores mount over the result with the widget
   *  instance context. Stale disconnected stores are unmounted first so
   *  re-rendering never duplicates polling/listeners/stores; a failed
   *  widget becomes a named failed surface and cannot break its siblings. */
  async composeTiles(root: HTMLElement): Promise<void> {
    if (!root.isConnected) return;
    // Retire stores whose host element left the DOM (Desktop re-render,
    // instance removal, or a replaced widget body). This is what keeps
    // repeated move/resize/open/close/configure cycles leak-free.
    this.panelStores = this.panelStores.filter(({ root: panelRoot, store }) => {
      if (!panelRoot.isConnected) {
        try { store.unmount?.(); } catch { /* isolated */ }
        return false;
      }
      return true;
    });
    const { modules } = await getModules().catch(() => ({ modules: [] as ModuleInfo[] }));
    const slots = [...root.querySelectorAll('[data-tile]')].filter((s) => !s.hasAttribute('data-tile-composed'));
    for (const slot of slots) {
      slot.setAttribute('data-tile-composed', '1');
      const type = slot.getAttribute('data-tile') ?? '';
      const label = slot.getAttribute('data-widget-title') || type;
      const m = /^([a-z0-9_-]+)\/([a-z0-9_-]+):([a-z][a-z0-9_-]*)$/.exec(type);
      if (!m) { this.markWidgetFailure(slot as HTMLElement, label, 'invalid widget type'); continue; }
      const owner = modules.find((x) => x.author === m[1] && x.name === m[2] && x.status === 'loaded');
      if (!owner) { this.markWidgetFailure(slot as HTMLElement, label, `module ${m[1]}/${m[2]} is not loaded`); continue; }
      try {
        await this.ensureModuleCss(owner);
        let html = await moduleFileText(owner.author, owner.name, `ext/widgets/${m[3]}.html`).catch(() => '');
        if (!html) html = await moduleFileText(owner.author, owner.name, `ext/tiles/${m[3]}.html`).catch(() => '');
        if (!html) { this.markWidgetFailure(slot as HTMLElement, label, `widget view not found: ext/widgets/${m[3]}.html`); continue; }
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const nodes = [...doc.body.childNodes].map((n) => document.importNode(n, true));
        slot.replaceChildren();
        for (const n of nodes) {
          if (n instanceof HTMLElement && !n.hasAttribute('data-module')) n.setAttribute('data-module', owner.id);
          slot.appendChild(n);
        }
      } catch (err) {
        this.markWidgetFailure(slot as HTMLElement, label, err instanceof Error ? err.message.split('\n')[0] : 'widget failed to compose');
      }
    }
    if (!root.isConnected) return;
    await this.mountPanelStores(root, modules);
  }

  /** Replace a failed widget surface with a named, readable failure card.
   *  The surface stays part of the layout; its siblings keep working. */
  private markWidgetFailure(target: HTMLElement, label: string, message: string): void {
    target.classList.add('widget-failed');
    target.setAttribute('data-widget-failed', '1');
    const box = document.createElement('div');
    box.className = 'dash-widget-failure';
    box.setAttribute('role', 'status');
    const title = document.createElement('strong');
    title.textContent = `Widget failed: ${label}`;
    const detail = document.createElement('span');
    detail.textContent = message.slice(0, 180);
    box.append(title, detail);
    target.replaceChildren(box);
    // A failed panel inside a widget marks its enclosing widget too.
    const closest = target.closest('[data-tile]');
    if (closest && closest !== target) closest.setAttribute('data-widget-failed', '1');
  }

  /** A module's stylesheet is global once loaded (v1's rule, the same
   *  one mountInto applies to pages): seam fragments need their
   *  contributor's sheet too, or fragment layout renders unstyled on
   *  pages the module itself never mounts (the dashboard above all). */
  private async ensureModuleCss(info: ModuleInfo): Promise<void> {
    if (this.cssLoaded.has(info.id)) return;
    this.cssLoaded.add(info.id);
    const css = await moduleFileText(info.author, info.name, 'style.css').catch(() => '');
    if (!css) return;
    const styleEl = document.createElement('style');
    styleEl.dataset.module = info.id;
    styleEl.textContent = css;
    document.head.appendChild(styleEl);
  }

  /** Panels (Step 7): a contribution fragment whose root carries
   *  data-panel-store="<file>.ts" gets that file compiled and mounted as a
   *  store against the fragment root, with the CONTRIBUTING module's
   *  brokered API. Panel stores unmount with the host. */
  private async mountPanelStores(root: HTMLElement, modules: ModuleInfo[]): Promise<void> {
    const panels = [...root.querySelectorAll('[data-panel-store]')].filter((p) => !p.hasAttribute('data-panel-mounted'));
    for (const panelEl of panels) {
      panelEl.setAttribute('data-panel-mounted', '1');
      const ownerId = panelEl.getAttribute('data-module');
      const storeFile = panelEl.getAttribute('data-panel-store');
      const owner = modules.find((m) => m.id === ownerId && m.status === 'loaded');
      if (!owner || !storeFile) continue;
      const panelRoot = panelEl as HTMLElement;
      const label = panelEl.closest('[data-widget-title]')?.getAttribute('data-widget-title') || owner.title || owner.id;
      try {
        const compiledName = storeFile.replace(/\.ts$/, '.js');
        const mod = (await import(/* @vite-ignore */ compiledModuleUrl(owner.author, owner.name, compiledName))) as { createStore?: (h: ModuleHostApi) => ModuleStore };
        if (typeof mod.createStore !== 'function') {
          this.markWidgetFailure(panelRoot, label, `widget store ${storeFile} has no createStore export`);
          continue;
        }
        const surfaceEl = panelEl.closest('[data-widget-instance]') as HTMLElement | null;
        let widget: WidgetSurfaceContext | undefined;
        if (surfaceEl) {
          let config: Record<string, unknown> = {};
          const raw = surfaceEl.getAttribute('data-widget-config');
          if (raw) {
            try {
              const parsed = JSON.parse(raw) as unknown;
              if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) config = parsed as Record<string, unknown>;
            } catch { /* malformed config is treated as empty */ }
          }
          widget = {
            kind: surfaceEl.getAttribute('data-widget-surface') === 'space-widget' ? 'space-widget' : 'desktop-widget',
            instanceId: surfaceEl.getAttribute('data-widget-instance') ?? '',
            config,
            ownerApp: surfaceEl.getAttribute('data-widget-app') || null,
          };
        }
        const store = mod.createStore(this.makeHostApi(owner, widget));
        this.panelStores.push({ root: panelRoot, store });
        try {
          await store.mount(panelRoot);
        } catch (err) {
          this.panelStores = this.panelStores.filter((entry) => entry.store !== store);
          try { store.unmount?.(); } catch { /* isolated */ }
          this.markWidgetFailure(panelRoot, label, err instanceof Error ? err.message.split('\n')[0] : 'widget store failed');
        }
      } catch (err) {
        this.markWidgetFailure(panelRoot, label, err instanceof Error ? err.message.split('\n')[0] : 'widget store failed to load');
      }
    }
  }

  private makeHostApi(info: ModuleInfo, widget?: WidgetSurfaceContext, surface?: SurfaceContext): ModuleHostApi {
    return {
      moduleId: info.id,
      ...(widget ? { widget } : {}),
      ...(surface ? { surface } : {}),
      api: {
        get: <T = unknown>(path: string) => api<T>(path),
        post: <T = unknown>(path: string, body?: unknown) => api<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) }),
        del: <T = unknown>(path: string) => api<T>(path, { method: 'DELETE' }),
        put: <T = unknown>(path: string, body?: unknown) => api<T>(path, { method: 'PUT', body: body === undefined ? undefined : JSON.stringify(body) }),
        download: async (path: string, filename: string) => {
          const res = await fetch(path, { headers: { Authorization: `Bearer ${getToken() ?? ''}` } });
          if (!res.ok) throw new Error(`${path} -> HTTP ${res.status}`);
          const blob = await res.blob();
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url; a.download = filename;
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 4000);
        },
        moduleFile: (rel: string) => moduleFileText(info.author, info.name, rel),
        moduleStorage: (rel?: string) => api(`/api/modules/${info.author}/${info.name}/storage${rel ? `/${rel.split('/').map(encodeURIComponent).join('/')}` : ''}`),
        modules: async () => (await getModules()).modules,
        stream: async (path: string, body: unknown, onText: (chunk: string) => void, signal?: AbortSignal) => {
          const res = await fetch(path, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getToken() ?? ''}` },
            body: JSON.stringify(body),
            signal,
          });
          if (!res.ok || !res.body) throw new Error(`${path} -> HTTP ${res.status}`);
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          try {
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              onText(decoder.decode(value, { stream: true }));
            }
          } finally {
            try { reader.releaseLock(); } catch { /* already released */ }
          }
        },
      },
      navigate: (route: string) => { location.hash = route; },
      toast: (message: string, kind?: 'info' | 'success' | 'error') => { showToast(message, kind); },
      composeTiles: (root: HTMLElement) => this.composeTiles(root),
      markdown: {
        render: (text: string, variant?: 'message' | 'widget') => renderMarkdown(text, variant),
      },
      ui: {
        toast: (message: string, kind?: 'info' | 'success' | 'error') => { showToast(message, kind); },
        confirm: (message: string) => confirmDialog(message),
      },
      storage: {
        get: async <T = unknown>(key: string): Promise<T | null> => {
          try {
            const r = await api<{ ok: true; value: T | null }>(`/api/modules/${info.author}/${info.name}/kv/${encodeURIComponent(key)}`);
            return r.value;
          } catch (e) {
            if (e instanceof Error && /HTTP 404/.test(e.message)) return null;
            throw e;
          }
        },
        set: async (key: string, value: unknown): Promise<void> => {
          await api(`/api/modules/${info.author}/${info.name}/kv/${encodeURIComponent(key)}`, { method: 'PUT', body: JSON.stringify({ value }) });
        },
        remove: async (key: string): Promise<void> => {
          await api(`/api/modules/${info.author}/${info.name}/kv/${encodeURIComponent(key)}`, { method: 'DELETE' });
        },
      },
      events: {
        emit: (name: string, detail?: unknown) => { window.dispatchEvent(new CustomEvent(name, { detail })); },
        on: (name: string, handler: (detail: unknown) => void) => {
          const fn = (e: Event) => { handler((e as CustomEvent).detail); };
          window.addEventListener(name, fn);
          return () => { window.removeEventListener(name, fn); };
        },
      },
      shell: {
        listApps: () => this.listApps(),
        openApp: (id: string, options?: ShellAppOpenOptions) => this.openApp(id, options),
        closeBeside: () => this.closeBeside(),
        besideApp: () => this.besideApp(),
        activeApp: () => this.activeApp(),
        onActiveApp: (handler) => this.onActiveApp(handler),
        mountSettingsPane: (target, ownerId, paneId) => this.mountSettingsPane(target, ownerId, paneId),
        listCommands: () => this.listCommands(),
        runCommand: (id: string) => this.runCommand(id),
        listMenus: () => this.listMenus(),
        listActiveMenus: () => this.listActiveMenus(),
        listStatus: () => this.listStatus(),
        publishStatus: (statusId, value) => this.publishStatus(info.id, statusId, value),
        onStatus: (handler) => this.onStatus(handler),
        listContexts: () => this.listContexts(),
        publishContext: (contextId, value) => this.publishContext(info.id, contextId, value),
        clearContext: (contextId) => this.clearContext(info.id, contextId),
        onContexts: (handler) => this.onContexts(handler),
        listSettings: () => this.listSettings(),
        openSettings: (ownerId, paneId) => this.openSettings(ownerId, paneId),
        chrome: () => this.chrome(),
        spaceOpen: () => this.spaceOpen(),
        setSpaceOpen: (open) => this.setSpaceOpen(open),
        onSpaceOpen: (handler) => this.onSpaceOpen(handler),
        activeSpace: () => this.activeSpace(),
        setActiveSpace: (context) => this.setActiveSpace(context),
        onActiveSpace: (handler) => this.onActiveSpace(handler),
        mountSurface: (target, request) => this.mountSurface(target, request),
      },
    };
  }
}

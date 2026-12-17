// The window host (Phase 2B Step 3). The shell shrinks to this: load the
// backend's module index, mount a module's view into the stage, compose
// its seams from every module's contributions, load its compiled store
// and hand it the brokered API. The host holds no truth — the index, the
// view files, and every API read come from the backend, every time.
import { api, getToken, getModules, moduleFileText, compiledModuleUrl, type ModuleInfo } from './api.js';
import { __setCurrentHost } from './host-api.js';

export interface StorageListing { ok: true; path: string; entries: { name: string; dir: boolean; size: number }[] }
export interface StorageRead { ok: true; file: { path: string; content?: string; size?: number; truncated?: boolean; binary?: boolean } }

export interface BrokeredApi {
  get<T = unknown>(path: string): Promise<T>;
  post<T = unknown>(path: string, body?: unknown): Promise<T>;
  del<T = unknown>(path: string): Promise<T>;
  moduleFile(rel: string): Promise<string>;
  moduleStorage(rel?: string): Promise<StorageListing | StorageRead>;
  modules(): Promise<ModuleInfo[]>;
  stream(path: string, body: unknown, onText: (chunk: string) => void, signal?: AbortSignal): Promise<void>;
}

export interface ModuleHostApi {
  moduleId: string;
  api: BrokeredApi;
  navigate(route: string): void;
}

export interface ModuleStore {
  mount(el: HTMLElement): void | Promise<void>;
  unmount?(): void;
}

export class WindowHost {
  private store: ModuleStore | null = null;
  private panelStores: ModuleStore[] = [];
  private styleEl: HTMLStyleElement | null = null;
  private mountedId: string | null = null;

  constructor(private stage: HTMLElement) {}

  get currentModule(): string | null { return this.mountedId; }

  unmount(): void {
    try { this.store?.unmount?.(); } catch { /* a store's unmount never breaks the host */ }
    for (const s of this.panelStores) { try { s.unmount?.(); } catch { /* isolated */ } }
    this.panelStores = [];
    this.store = null;
    this.mountedId = null;
    this.styleEl?.remove();
    this.styleEl = null;
    this.stage.innerHTML = '';
    __setCurrentHost(null);
  }

  async mount(author: string, name: string): Promise<void> {
    this.unmount();
    const handle = await this.mountInto(this.stage, author, name);
    if (handle) { this.store = handle.store; this.styleEl = handle.styleEl; this.mountedId = handle.id; }
  }

  /** The shared mount sequence, used by the stage and the overlay: fetch
   *  the view, inject the module stylesheet, compose seams, run the store. */
  private async mountInto(target: HTMLElement, author: string, name: string): Promise<{ store: ModuleStore | null; styleEl: HTMLStyleElement | null; id: string } | null> {
    const { modules } = await getModules();
    const info = modules.find((m) => m.author === author && m.name === name);
    if (!info) { target.innerHTML = `<p class="muted">Module ${author}/${name} not found.</p>`; return null; }
    if (info.status !== 'loaded') {
      target.innerHTML = `<p class="muted">Module ${info.title} is ${info.status}${info.loadError ? `: ${info.loadError}` : ''}</p>`;
      return null;
    }
    if (!info.hasView) { target.innerHTML = `<p class="muted">${info.title} has no view.</p>`; return null; }

    const viewHtml = await moduleFileText(author, name, 'view.html').catch(() => '');
    target.innerHTML = viewHtml;

    // Module stylesheet: global by design (v1's rule — modules behave).
    let styleEl: HTMLStyleElement | null = null;
    const css = await moduleFileText(author, name, 'style.css').catch(() => '');
    if (css) {
      styleEl = document.createElement('style');
      styleEl.dataset.module = info.id;
      styleEl.textContent = css;
      document.head.appendChild(styleEl);
    }

    await this.composeSeamsIn(target, modules);

    let store: ModuleStore | null = null;
    if (info.hasStore && info.storeFile) {
      const hostApi = this.makeHostApi(info);
      __setCurrentHost(hostApi);
      const mod = (await import(/* @vite-ignore */ compiledModuleUrl(author, name, info.storeFile))) as { createStore?: (h: ModuleHostApi) => ModuleStore };
      if (typeof mod.createStore !== 'function') throw new Error(`${info.id}: store has no createStore export`);
      store = mod.createStore(hostApi);
      await store.mount(target);
    }
    return { store, styleEl, id: info.id };
  }

  /* ---- the overlay mount (Step 8): one module, second citizenship ---- */

  private overlayEl: HTMLElement | null = null;
  private overlayHandle: { store: ModuleStore | null; styleEl: HTMLStyleElement | null; id: string } | null = null;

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
      if (!slots.length) return;
      for (const slot of slots) {
        slot.setAttribute('data-composed', '1');
        const seam = slot.getAttribute('seam');
        if (!seam) continue;
        const contribs = modules.flatMap((m) => m.contributions.filter((c) => c.seam === seam).map((c) => ({ module: m, path: c.path })));
        const fragments: { order: number; nodes: Node[]; moduleId: string }[] = [];
        for (const c of contribs) {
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
      const owner = modules.find((m) => m.id === ownerId);
      if (!owner || !storeFile) continue;
      try {
        const compiledName = storeFile.replace(/\.ts$/, '.js');
        const mod = (await import(/* @vite-ignore */ compiledModuleUrl(owner.author, owner.name, compiledName))) as { createStore?: (h: ModuleHostApi) => ModuleStore };
        if (typeof mod.createStore !== 'function') continue;
        const store = mod.createStore(this.makeHostApi(owner));
        this.panelStores.push(store);
        await store.mount(panelEl as HTMLElement);
      } catch { /* a broken panel never breaks the composition */ }
    }
  }

  private makeHostApi(info: ModuleInfo): ModuleHostApi {
    return {
      moduleId: info.id,
      api: {
        get: <T = unknown>(path: string) => api<T>(path),
        post: <T = unknown>(path: string, body?: unknown) => api<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) }),
        del: <T = unknown>(path: string) => api<T>(path, { method: 'DELETE' }),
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
    };
  }
}

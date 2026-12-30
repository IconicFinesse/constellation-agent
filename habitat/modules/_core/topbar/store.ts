import type { ModuleHostApi, ModuleStore, ShellAppInfo } from 'ca:host';

// The top bar's behavior (0.82.0; Applications menu added 0.108.0).
// The bar itself — structure and styling — is this module's fragment +
// stylesheet; what lives here is the live wiring: the holds badge,
// Logout, and the generated Applications menu. The menu reads the
// backend's shell presentation registry through host.shell; it never
// scans manifests or hard-codes app links itself.

interface HoldsResponse { holds: unknown[] }

export function createStore(host: ModuleHostApi): ModuleStore {
  let root: HTMLElement | null = null;
  let timer: number | null = null;
  let disposed = false;
  let toggle: HTMLButtonElement | null = null;
  let menu: HTMLElement | null = null;
  let renderSeq = 0;
  let activeApp: ShellAppInfo | null = null;
  let unsubscribeShell: (() => void) | null = null;

  const appItems = (): HTMLAnchorElement[] =>
    menu ? [...menu.querySelectorAll<HTMLAnchorElement>('.topbar-app-link')] : [];

  const closeApps = (restoreFocus = false): void => {
    renderSeq++;
    if (menu) menu.hidden = true;
    if (toggle) toggle.setAttribute('aria-expanded', 'false');
    if (restoreFocus) toggle?.focus();
  };

  const updateActive = (): void => {
    for (const a of appItems()) {
      if (activeApp && a.dataset.appId === activeApp.id) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    }
  };

  const renderApps = (apps: ShellAppInfo[]): void => {
    if (!menu) return;
    menu.replaceChildren();
    if (!apps.length) {
      const empty = document.createElement('p');
      empty.className = 'topbar-apps-empty';
      empty.textContent = 'No applications available.';
      menu.appendChild(empty);
      return;
    }
    for (const app of apps) {
      const link = document.createElement('a');
      link.className = 'topbar-app-link';
      link.href = app.route;
      link.setAttribute('role', 'menuitem');
      link.dataset.appId = app.id;
      const icon = document.createElement('x-icon');
      icon.className = 'topbar-app-icon';
      icon.textContent = app.icon || 'apps';
      const copy = document.createElement('span');
      copy.className = 'topbar-app-copy';
      const title = document.createElement('span');
      title.className = 'topbar-app-title';
      title.textContent = app.title;
      copy.appendChild(title);
      if (app.description) {
        const desc = document.createElement('span');
        desc.className = 'topbar-app-desc';
        desc.textContent = app.description;
        copy.appendChild(desc);
      }
      link.append(icon, copy);
      link.addEventListener('click', (ev) => {
        if (ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
        ev.preventDefault();
        closeApps();
        void host.shell.openApp(app.id).then((ok) => {
          if (!ok) host.toast(`Could not open ${app.title}.`, 'error');
        });
      });
      menu.appendChild(link);
    }
    updateActive();
  };

  const openApps = async (focusFirst: boolean): Promise<void> => {
    if (!menu || !toggle) return;
    menu.hidden = false;
    toggle.setAttribute('aria-expanded', 'true');
    const seq = ++renderSeq;
    let apps: ShellAppInfo[] = [];
    let failed = false;
    try {
      apps = await host.shell.listApps();
    } catch {
      failed = true;
    }
    if (seq !== renderSeq || disposed || !menu) return;
    if (failed) {
      menu.replaceChildren();
      const err = document.createElement('p');
      err.className = 'topbar-apps-empty is-error';
      err.textContent = 'Applications could not be loaded.';
      menu.appendChild(err);
      return;
    }
    renderApps(apps);
    if (focusFirst) appItems()[0]?.focus();
  };

  const moveFocus = (delta: number): void => {
    const items = appItems();
    if (!items.length) return;
    const current = items.indexOf(document.activeElement as HTMLAnchorElement);
    const next = current < 0 ? (delta > 0 ? 0 : items.length - 1) : (current + delta + items.length) % items.length;
    items[next].focus();
  };

  const onDocumentPointerDown = (ev: Event): void => {
    if (!root || !menu || menu.hidden) return;
    const box = root.querySelector('.topbar-apps');
    if (box && !box.contains(ev.target as Node)) closeApps();
  };

  const onDocumentKeyDown = (ev: KeyboardEvent): void => {
    if (ev.key === 'Escape' && menu && !menu.hidden) {
      ev.preventDefault();
      closeApps(true);
    }
  };

  const onHashChange = (): void => { closeApps(); };

  const poll = async (): Promise<void> => {
    if (!root) return;
    const btn = root.querySelector<HTMLElement>('.topbar-holds');
    const count = root.querySelector<HTMLElement>('.topbar-holds-count');
    if (!btn || !count) return;
    try {
      const res = await host.api.get<HoldsResponse>('/api/holds');
      if (disposed) return;
      const n = Array.isArray(res?.holds) ? res.holds.length : 0;
      count.textContent = String(n);
      btn.hidden = n === 0;
      btn.title = n === 1 ? '1 pending approval' : `${n} pending approvals`;
    } catch { /* signed out or offline — the badge just stays as it was */ }
  };

  return {
    mount(el: HTMLElement): void {
      root = el;
      toggle = el.querySelector<HTMLButtonElement>('.topbar-apps-toggle');
      menu = el.querySelector<HTMLElement>('.topbar-apps-menu');
      activeApp = host.shell.activeApp();
      updateActive();
      toggle?.addEventListener('click', () => {
        if (menu && !menu.hidden) closeApps();
        else void openApps(true);
      });
      toggle?.addEventListener('keydown', (ev) => {
        if (ev.key === 'ArrowDown') {
          ev.preventDefault();
          if (menu?.hidden) void openApps(true);
          else appItems()[0]?.focus();
        }
      });
      menu?.addEventListener('keydown', (ev) => {
        if (ev.key === 'ArrowDown') { ev.preventDefault(); moveFocus(1); }
        else if (ev.key === 'ArrowUp') { ev.preventDefault(); moveFocus(-1); }
        else if (ev.key === 'Home') { ev.preventDefault(); appItems()[0]?.focus(); }
        else if (ev.key === 'End') { ev.preventDefault(); const items = appItems(); items[items.length - 1]?.focus(); }
        else if (ev.key === 'Tab') closeApps();
      });
      document.addEventListener('pointerdown', onDocumentPointerDown);
      document.addEventListener('keydown', onDocumentKeyDown);
      window.addEventListener('hashchange', onHashChange);
      unsubscribeShell = host.shell.onActiveApp((app) => {
        activeApp = app;
        updateActive();
      });
      const holdsBtn = el.querySelector<HTMLElement>('.topbar-holds');
      holdsBtn?.addEventListener('click', () => { location.hash = '#/m/_core/approvals'; });
      const logoutBtn = el.querySelector<HTMLElement>('.topbar-logout');
      logoutBtn?.addEventListener('click', () => {
        document.dispatchEvent(new CustomEvent('ca:sign-out'));
      });
      void poll();
      timer = window.setInterval(() => { void poll(); }, 2500);
    },
    unmount(): void {
      disposed = true;
      renderSeq++;
      if (timer !== null) { window.clearInterval(timer); timer = null; }
      document.removeEventListener('pointerdown', onDocumentPointerDown);
      document.removeEventListener('keydown', onDocumentKeyDown);
      window.removeEventListener('hashchange', onHashChange);
      unsubscribeShell?.();
      unsubscribeShell = null;
      toggle = null;
      menu = null;
      root = null;
    },
  };
}

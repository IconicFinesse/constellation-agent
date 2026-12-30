import type {
  ModuleHostApi, ModuleStore, ShellAppInfo, ShellCommandInfo, ShellMenuInfo, ShellStatusInfo,
} from 'ca:host';

// Menu Bar behavior (0.109.0, evolving 0.82.0/0.108.0). The bar's
// structure/styling live in this module's fragment + stylesheet. All
// structural entries come from typed host.shell registries: the
// Constellation menu and its commands, the active application's menus,
// generated Applications, and typed status contributions.

interface HoldsResponse { holds: unknown[] }
interface Health { image: string; phase: number; phaseLabel?: string; step: number; authConfigured?: boolean }

export function createStore(host: ModuleHostApi): ModuleStore {
  let root: HTMLElement | null = null;
  let appsToggle: HTMLButtonElement | null = null;
  let appsMenu: HTMLElement | null = null;
  let constellationToggle: HTMLButtonElement | null = null;
  let constellationMenu: HTMLElement | null = null;
  let activeMenusHost: HTMLElement | null = null;
  let statusHost: HTMLElement | null = null;
  let timer: number | null = null;
  let disposed = false;
  let renderSeq = 0;
  let activeRenderSeq = 0;
  let statusRenderSeq = 0;
  let lastToggle: HTMLElement | null = null;
  let activeApp: ShellAppInfo | null = null;
  let unsubscribeShell: (() => void) | null = null;
  let unsubscribeStatus: (() => void) | null = null;
  let unsubscribeSpace: (() => void) | null = null;
  let lastHolds = -1;
  let aboutEl: HTMLElement | null = null;

  const dropdowns = (): HTMLElement[] => root ? [...root.querySelectorAll<HTMLElement>('.topbar-dropdown')] : [];
  const toggles = (): HTMLElement[] => root ? [...root.querySelectorAll<HTMLElement>('[data-dropdown-toggle]')] : [];
  const focusableItems = (box: HTMLElement): HTMLElement[] =>
    [...box.querySelectorAll<HTMLElement>('button:not(:disabled), a[href]')];

  const closeAll = (restoreFocus = false): void => {
    renderSeq++;
    for (const d of dropdowns()) d.hidden = true;
    for (const t of toggles()) t.setAttribute('aria-expanded', 'false');
    if (restoreFocus) lastToggle?.focus();
    lastToggle = null;
  };

  const errorText = (box: HTMLElement, text: string): void => {
    const p = document.createElement('p');
    p.className = 'topbar-apps-empty is-error';
    p.textContent = text;
    box.replaceChildren(p);
  };

  const renderCommands = (box: HTMLElement, commands: ShellCommandInfo[], emptyText = 'No commands available.'): void => {
    box.replaceChildren();
    const visible = commands.filter((c) => c.visible);
    if (!visible.length) {
      const p = document.createElement('p');
      p.className = 'topbar-apps-empty';
      p.textContent = emptyText;
      box.appendChild(p);
      return;
    }
    for (const cmd of visible) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'topbar-command-item';
      item.setAttribute('role', 'menuitem');
      item.dataset.commandId = cmd.id;
      item.disabled = !cmd.enabled;
      const icon = document.createElement('x-icon');
      icon.className = 'topbar-app-icon';
      icon.textContent = cmd.icon || 'chevron_right';
      const copy = document.createElement('span');
      copy.className = 'topbar-app-copy';
      const title = document.createElement('span');
      title.className = 'topbar-app-title';
      title.textContent = cmd.title;
      copy.appendChild(title);
      if (cmd.description) {
        const desc = document.createElement('span');
        desc.className = 'topbar-app-desc';
        desc.textContent = cmd.description;
        copy.appendChild(desc);
      }
      item.append(icon, copy);
      if (cmd.shortcut) {
        const key = document.createElement('span');
        key.className = 'topbar-command-shortcut';
        key.textContent = cmd.shortcut;
        item.appendChild(key);
      }
      item.addEventListener('click', () => {
        if (!cmd.enabled) return;
        closeAll();
        void host.shell.runCommand(cmd.id).then((ok) => {
          if (!ok) host.toast(`Could not run ${cmd.title}.`, 'error');
        });
      });
      box.appendChild(item);
    }
  };

  const renderApps = (menu: HTMLElement, apps: ShellAppInfo[]): void => {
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
      if (activeApp?.id === app.id) link.setAttribute('aria-current', 'page');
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
        closeAll();
        void host.shell.openApp(app.id).then((ok) => {
          if (!ok) host.toast(`Could not open ${app.title}.`, 'error');
        });
      });
      menu.appendChild(link);
    }
  };

  const syncFrameLinks = (): void => {
    for (const a of document.querySelectorAll<HTMLAnchorElement>('.topbar .frame-link')) {
      const href = a.getAttribute('href') || '';
      const active = !!activeApp && (href === activeApp.route || href.endsWith(`/${activeApp.id}`));
      if (active) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    }
  };

  const updateActiveApps = (): void => {
    if (!appsMenu) return;
    for (const a of appsMenu.querySelectorAll<HTMLAnchorElement>('.topbar-app-link')) {
      if (activeApp && a.dataset.appId === activeApp.id) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    }
    syncFrameLinks();
  };

  const openDropdown = async (
    toggle: HTMLElement,
    dropdown: HTMLElement,
    populate: () => Promise<void>,
    focusFirst = false,
  ): Promise<void> => {
    closeAll();
    lastToggle = toggle;
    dropdown.hidden = false;
    toggle.setAttribute('aria-expanded', 'true');
    const seq = ++renderSeq;
    try {
      await populate();
    } catch {
      if (seq === renderSeq) errorText(dropdown, 'This menu could not be loaded.');
    }
    if (seq !== renderSeq || disposed) return;
    if (focusFirst) focusableItems(dropdown)[0]?.focus();
  };

  const wireDropdown = (
    toggle: HTMLElement,
    dropdown: HTMLElement,
    populate: () => Promise<void>,
  ): void => {
    toggle.addEventListener('click', () => {
      if (!dropdown.hidden) closeAll();
      else void openDropdown(toggle, dropdown, populate, false);
    });
    toggle.addEventListener('keydown', (ev) => {
      if (ev.key === 'ArrowDown') {
        ev.preventDefault();
        if (dropdown.hidden) void openDropdown(toggle, dropdown, populate, true);
        else focusableItems(dropdown)[0]?.focus();
      }
    });
    dropdown.addEventListener('keydown', (ev) => {
      const items = focusableItems(dropdown);
      if (!items.length) return;
      const current = items.indexOf(document.activeElement as HTMLElement);
      if (ev.key === 'ArrowDown') { ev.preventDefault(); items[current < 0 ? 0 : (current + 1) % items.length].focus(); }
      else if (ev.key === 'ArrowUp') { ev.preventDefault(); items[current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length].focus(); }
      else if (ev.key === 'Home') { ev.preventDefault(); items[0].focus(); }
      else if (ev.key === 'End') { ev.preventDefault(); items[items.length - 1].focus(); }
      else if (ev.key === 'Tab') closeAll();
    });
  };

  const renderActiveMenus = async (): Promise<void> => {
    if (!activeMenusHost) return;
    const seq = ++activeRenderSeq;
    let menus: ShellMenuInfo[] = [];
    try {
      menus = await host.shell.listActiveMenus();
    } catch { /* signed out or offline */ }
    if (seq !== activeRenderSeq || disposed || !activeMenusHost) return;
    activeMenusHost.replaceChildren();
    for (const menu of menus.filter((m) => m.ownerId !== '_core/topbar')) {
      const wrap = document.createElement('div');
      wrap.className = 'topbar-app-menu';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'topbar-menu-toggle';
      btn.dataset.dropdownToggle = '';
      btn.setAttribute('aria-haspopup', 'menu');
      btn.setAttribute('aria-expanded', 'false');
      const label = document.createElement('span');
      label.textContent = menu.title;
      const caret = document.createElement('x-icon');
      caret.className = 'topbar-menu-caret';
      caret.textContent = 'expand_more';
      btn.append(label, caret);
      const dropdown = document.createElement('div');
      dropdown.className = 'topbar-dropdown topbar-menu-dropdown';
      dropdown.setAttribute('role', 'menu');
      dropdown.setAttribute('aria-label', menu.title);
      dropdown.hidden = true;
      const dropdownId = `topbar-menu-${menu.id.replace(/[^a-z0-9_-]/gi, '-')}`;
      dropdown.id = dropdownId;
      btn.setAttribute('aria-controls', dropdownId);
      wrap.append(btn, dropdown);
      activeMenusHost.appendChild(wrap);
      wireDropdown(btn, dropdown, async () => {
        renderCommands(dropdown, menu.commands);
      });
    }
  };

  const renderStatus = async (): Promise<void> => {
    if (!statusHost) return;
    const seq = ++statusRenderSeq;
    let entries: ShellStatusInfo[] = [];
    try {
      entries = await host.shell.listStatus();
    } catch { return; }
    if (seq !== statusRenderSeq || disposed || !statusHost) return;
    statusHost.replaceChildren();
    for (const entry of entries) {
      if (!entry.visible) continue;
      const clickable = !!entry.command && entry.command.enabled;
      const el = document.createElement(clickable ? 'button' : 'span');
      el.className = `topbar-status-item${entry.value?.tone ? ` is-${entry.value.tone}` : ''}`;
      el.dataset.statusId = entry.id;
      if (clickable) {
        (el as HTMLButtonElement).type = 'button';
        el.title = entry.description || entry.title;
        el.addEventListener('click', () => {
          const cmd = entry.command;
          if (cmd) void host.shell.runCommand(cmd.id);
        });
      } else {
        el.title = entry.description || entry.title;
      }
      const icon = document.createElement('x-icon');
      icon.textContent = entry.icon || 'monitor_heart';
      const text = document.createElement('span');
      text.className = 'topbar-status-text';
      const live = entry.value?.text?.trim();
      text.textContent = live || entry.title;
      el.append(icon, text);
      el.setAttribute('aria-label', live ? `${entry.title}: ${live}` : entry.title);
      if (clickable) el.setAttribute('aria-haspopup', 'dialog');
      statusHost.appendChild(el);
    }
  };

  const openAbout = async (): Promise<void> => {
    if (aboutEl) return;
    let health: Health | null = null;
    try { health = await host.api.get<Health>('/health'); } catch { /* still show product identity */ }
    if (disposed) return;
    const overlay = document.createElement('div');
    overlay.className = 'topbar-about-overlay';
    const card = document.createElement('div');
    card.className = 'topbar-about-card';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-label', 'About Constellation');
    const heading = document.createElement('h3');
    heading.textContent = 'Constellation Agent 2.0';
    const version = document.createElement('p');
    version.className = 'topbar-about-version';
    version.textContent = health?.image ?? 'Version unavailable';
    const phase = document.createElement('p');
    phase.className = 'topbar-about-meta';
    phase.textContent = health ? `Phase ${health.phaseLabel ?? health.phase} · step ${health.step}` : 'Engine details unavailable';
    const note = document.createElement('p');
    note.className = 'topbar-about-note';
    note.textContent = 'Apps, Settings, commands, status, and the Dock are module contributions on this product.';
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'topbar-about-close';
    close.textContent = 'Close';
    close.addEventListener('click', () => closeAbout());
    card.append(heading, version, phase, note, close);
    overlay.appendChild(card);
    overlay.addEventListener('pointerdown', (ev) => { if (ev.target === overlay) closeAbout(); });
    document.body.appendChild(overlay);
    aboutEl = overlay;
    close.focus();
  };

  const closeAbout = (): void => {
    aboutEl?.remove();
    aboutEl = null;
  };

  const onDocumentPointerDown = (ev: Event): void => {
    if (!root) return;
    const target = ev.target as Element | null;
    if (!target) return;
    if (!root.contains(target) || !target.closest('[data-dropdown-toggle], .topbar-dropdown')) closeAll();
  };

  const onDocumentKeyDown = (ev: KeyboardEvent): void => {
    if (ev.key !== 'Escape') return;
    if (aboutEl) { ev.preventDefault(); closeAbout(); return; }
    if (dropdowns().some((d) => !d.hidden)) {
      ev.preventDefault();
      closeAll(true);
    }
  };

  const onHashChange = (): void => { closeAll(); syncFrameLinks(); };
  const onAbout = (): void => { void openAbout(); };

  const poll = async (): Promise<void> => {
    if (!root) return;
    try {
      const res = await host.api.get<HoldsResponse>('/api/holds');
      if (disposed) return;
      const n = Array.isArray(res?.holds) ? res.holds.length : 0;
      if (n !== lastHolds) {
        lastHolds = n;
        host.shell.publishStatus('holds', {
          text: String(n), tone: 'warning', visible: n > 0,
        });
      }
    } catch { /* signed out or offline — status stays as it was */ }
  };

  return {
    mount(el: HTMLElement): void {
      root = el;
      disposed = false;
      appsToggle = el.querySelector<HTMLButtonElement>('.topbar-apps-toggle');
      appsMenu = el.querySelector<HTMLElement>('.topbar-apps-menu');
      constellationToggle = el.querySelector<HTMLButtonElement>('#topbar-constellation-toggle');
      constellationMenu = el.querySelector<HTMLElement>('#topbar-constellation-menu');
      activeMenusHost = el.querySelector<HTMLElement>('.topbar-active-menus');
      statusHost = el.querySelector<HTMLElement>('.topbar-status');

      const toggleSpace = (open: boolean): void => { root?.classList.toggle('space-open', open); };
      toggleSpace(host.shell.spaceOpen());
      unsubscribeSpace = host.shell.onSpaceOpen(toggleSpace);

      if (appsToggle && appsMenu) {
        wireDropdown(appsToggle, appsMenu, async () => {
          renderApps(appsMenu!, await host.shell.listApps());
        });
      }
      if (constellationToggle && constellationMenu) {
        wireDropdown(constellationToggle, constellationMenu, async () => {
          const menus = await host.shell.listMenus();
          const own = menus.find((m) => m.ownerId === '_core/topbar' && m.localId === 'constellation');
          renderCommands(constellationMenu!, own?.commands ?? [], 'The Constellation menu is unavailable.');
        });
      }

      document.addEventListener('pointerdown', onDocumentPointerDown);
      document.addEventListener('keydown', onDocumentKeyDown);
      window.addEventListener('hashchange', onHashChange);
      window.addEventListener('ca:shell-about', onAbout);
      unsubscribeShell = host.shell.onActiveApp((app) => {
        activeApp = app;
        updateActiveApps();
        void renderActiveMenus();
      });
      unsubscribeStatus = host.shell.onStatus(() => { void renderStatus(); });
      activeApp = host.shell.activeApp();
      updateActiveApps();
      void renderActiveMenus();
      window.requestAnimationFrame(syncFrameLinks);
      void renderStatus();
      void poll();
      timer = window.setInterval(() => { void poll(); }, 2500);
    },
    unmount(): void {
      disposed = true;
      renderSeq++;
      activeRenderSeq++;
      statusRenderSeq++;
      if (timer !== null) { window.clearInterval(timer); timer = null; }
      closeAbout();
      document.removeEventListener('pointerdown', onDocumentPointerDown);
      document.removeEventListener('keydown', onDocumentKeyDown);
      window.removeEventListener('hashchange', onHashChange);
      window.removeEventListener('ca:shell-about', onAbout);
      unsubscribeShell?.();
      unsubscribeStatus?.();
      unsubscribeSpace?.();
      unsubscribeShell = null;
      unsubscribeStatus = null;
      unsubscribeSpace = null;
      appsToggle = null;
      appsMenu = null;
      constellationToggle = null;
      constellationMenu = null;
      activeMenusHost = null;
      statusHost = null;
      root = null;
    },
  };
}

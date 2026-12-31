import type { ModuleHostApi, ModuleStore, ShellSettingsInfo } from 'ca:host';

// Settings host (0.109.0): owns the Settings frame, category navigation,
// search, and selection. Core pages and module contributions are all
// declared settings panes mounted with the contributing module's own
// compiled store and brokered API (replacing the 0.108.0 card list and
// the earlier monolithic store). One failing pane is isolated.

interface PaneHandle { mounted: boolean; error?: string; unmount(): void }
const CATEGORY_ORDER = ['Account', 'Agent', 'AI & Models', 'System', 'Modules'];

function parseRequestedPage(): string | null {
  const q = location.hash.split('?')[1] ?? '';
  const params = new URLSearchParams(q);
  const page = params.get('page');
  return page && page.trim() ? page.trim() : null;
}

export function createStore(host: ModuleHostApi): ModuleStore {
  let root: HTMLElement | null = null;
  let navHost: HTMLElement | null = null;
  let headHost: HTMLElement | null = null;
  let paneHost: HTMLElement | null = null;
  let searchInput: HTMLInputElement | null = null;
  let disposed = false;
  let pages: ShellSettingsInfo[] = [];
  let selected: string | null = null;
  let query = '';
  let loadSeq = 0;
  let mountSeq = 0;
  let activeMount: PaneHandle | null = null;
  let activePanes: PaneHandle[] = [];
  let live = false;
  let ctxSeq = 0;
  let offRefresh: (() => void) | null = null;

  async function publishContext(page: ShellSettingsInfo | null, note?: string): Promise<void> {
    const seq = ++ctxSeq;
    const summary = note ?? (page
      ? `Settings — viewing ${page.title} (${page.category}).`
      : 'Settings — no Settings page is open.');
    const ok = await host.shell.publishContext('settings', {
      summary,
      actions: ['open', 'provider', 'about-agent', 'refresh'],
    });
    if (seq !== ctxSeq) return;
    if (!live && ok) host.shell.clearContext('settings');
  }

  const sortedPages = (): ShellSettingsInfo[] => {
    const rank = (cat: string): number => {
      const i = CATEGORY_ORDER.findIndex((c) => c.toLowerCase() === cat.toLowerCase());
      return i < 0 ? CATEGORY_ORDER.length : i;
    };
    return [...pages].sort((a, b) =>
      rank(a.category) - rank(b.category)
      || a.category.localeCompare(b.category, undefined, { sensitivity: 'base' })
      || a.order - b.order
      || a.title.localeCompare(b.title, undefined, { sensitivity: 'base' })
      || a.fullId.localeCompare(b.fullId));
  };

  const pageMatches = (page: ShellSettingsInfo, q: string): boolean => {
    if (!q) return true;
    return [page.title, page.description, page.ownerTitle, page.category, ...page.keywords]
      .filter(Boolean).join(' ').toLowerCase().includes(q);
  };

  const renderNav = (): void => {
    if (!navHost) return;
    navHost.replaceChildren();
    const q = query.trim().toLowerCase();
    const visible = sortedPages().filter((p) => pageMatches(p, q));
    if (!visible.length) {
      const empty = document.createElement('p');
      empty.className = 'settings-nav-empty';
      empty.textContent = 'No settings pages match your search.';
      navHost.appendChild(empty);
      return;
    }
    let lastCategory = '';
    for (const page of visible) {
      if (page.category !== lastCategory) {
        lastCategory = page.category;
        const label = document.createElement('div');
        label.className = 'settings-nav-category';
        label.textContent = page.category;
        navHost.appendChild(label);
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `settings-nav-item${page.fullId === selected ? ' is-active' : ''}`;
      btn.dataset.settingsPage = page.fullId;
      btn.dataset.settingsOwner = page.ownerId;
      btn.dataset.settingsPane = page.id;
      if (page.fullId === selected) btn.setAttribute('aria-current', 'page');
      const icon = document.createElement('x-icon');
      icon.className = 'settings-nav-icon';
      icon.textContent = page.icon || page.ownerIcon || 'settings';
      const copy = document.createElement('span');
      copy.className = 'settings-nav-copy';
      const title = document.createElement('span');
      title.className = 'settings-nav-title';
      title.textContent = page.title;
      const owner = document.createElement('span');
      owner.className = 'settings-nav-owner';
      owner.textContent = page.ownerTitle;
      copy.append(title);
      // The Settings host's own panes need no "Settings" subline — the whole
      // section is Settings. Contributed panes keep their owner name unless it
      // simply repeats the pane title (About Constellation Agent).
      if (page.ownerId !== '_core/settings' && page.ownerTitle !== page.title) copy.append(owner);
      btn.append(icon, copy);
      btn.addEventListener('click', () => { void selectPage(page.fullId, true); });
      navHost.appendChild(btn);
    }
  };

  const renderHead = (page: ShellSettingsInfo): void => {
    if (!headHost) return;
    headHost.replaceChildren();
    const icon = document.createElement('x-icon');
    icon.className = 'settings-page-icon';
    icon.textContent = page.icon || page.ownerIcon || 'settings';
    const copy = document.createElement('div');
    copy.className = 'settings-page-heading';
    const title = document.createElement('h3');
    title.textContent = page.title;
    const meta = document.createElement('div');
    meta.className = 'settings-page-meta';
    const owner = document.createElement('span');
    owner.textContent = page.ownerTitle;
    const category = document.createElement('span');
    category.textContent = page.category;
    if (page.ownerId !== '_core/settings' && page.ownerTitle !== page.title) meta.append(owner);
    meta.append(category);
    copy.appendChild(title);
    copy.appendChild(meta);
    if (page.description) {
      const desc = document.createElement('p');
      desc.className = 'settings-page-desc';
      desc.textContent = page.description;
      copy.appendChild(desc);
    }
    headHost.append(icon, copy);
  };

  const unmountActive = (): void => {
    if (activeMount) {
      try { activeMount.unmount(); } catch { /* pane isolation */ }
      activeMount = null;
    }
  };

  const selectPage = async (fullId: string, updateUrl: boolean): Promise<void> => {
    const page = pages.find((p) => p.fullId === fullId) ?? null;
    selected = page?.fullId ?? null;
    if (!paneHost) return;
    // Each Settings page opens at its top: a scrolled pane must never carry
    // its scroll position into the next page (content slid under the menu bar).
    try { window.scrollTo(0, 0); } catch { /* non-browser test */ }
    unmountActive();
    const seq = ++mountSeq;
    paneHost.replaceChildren();
    if (!page) {
      selected = null;
      if (headHost) headHost.replaceChildren();
      renderNav();
      const p = document.createElement('p');
      p.className = 'settings-note';
      p.textContent = 'This Settings page is not available.';
      paneHost.appendChild(p);
      void publishContext(null, 'Settings — this Settings page is not available.');
      return;
    }
    if (updateUrl) {
      const nextHash = `#/m/_core/settings?page=${encodeURIComponent(page.fullId)}`;
      if (location.hash !== nextHash) {
        history.replaceState(null, '', `${location.pathname}${location.search}${nextHash}`);
      }
    }
    renderNav();
    renderHead(page);
    void publishContext(page);
    const section = document.createElement('section');
    section.className = 'settings-module-pane';
    section.dataset.settingsOwner = page.ownerId;
    section.dataset.settingsPane = page.id;
    const body = document.createElement('div');
    body.className = 'settings-module-body';
    section.appendChild(body);
    paneHost.appendChild(section);
    let mount: PaneHandle;
    try {
      mount = await host.shell.mountSettingsPane(body, page.ownerId, page.id);
    } catch (err) {
      mount = { mounted: false, error: err instanceof Error ? err.message : 'mount failed', unmount() {} };
    }
    if (disposed || seq !== mountSeq || !root) { try { mount.unmount(); } catch { /* noop */ } return; }
    activeMount = mount;
    activePanes.push(mount);
    if (!mount.mounted) {
      const error = document.createElement('p');
      error.className = 'settings-out is-error';
      error.textContent = `This pane could not be mounted: ${mount.error ?? 'unknown error'}`;
      body.replaceChildren(error);
    }
  };

  const load = async (): Promise<void> => {
    const seq = ++loadSeq;
    let next: ShellSettingsInfo[] = [];
    try {
      next = await host.shell.listSettings();
    } catch (err) {
      if (disposed || seq !== loadSeq || !paneHost) return;
      pages = [];
      renderNav();
      paneHost.replaceChildren();
      const p = document.createElement('p');
      p.className = 'settings-out is-error';
      p.textContent = `Could not list Settings pages: ${err instanceof Error ? err.message : 'request failed'}`;
      paneHost.appendChild(p);
      void publishContext(null, 'Settings — Settings pages could not be listed.');
      return;
    }
    if (disposed || seq !== loadSeq) return;
    pages = next;
    const requested = parseRequestedPage();
    const target = pages.find((p) => p.fullId === requested)?.fullId ?? pages[0]?.fullId ?? null;
    if (target) await selectPage(target, requested !== target);
    else {
      selected = null;
      renderNav();
      if (headHost) headHost.replaceChildren();
      if (paneHost) {
        paneHost.replaceChildren();
        const p = document.createElement('p');
        p.className = 'settings-note';
        p.textContent = 'No Settings pages are available.';
        paneHost.appendChild(p);
      }
      void publishContext(null, 'Settings — no Settings pages are available.');
    }
  };

  const onSearch = (): void => {
    query = searchInput?.value ?? '';
    renderNav();
  };
  const onHash = (): void => {
    const requested = parseRequestedPage();
    if (requested && requested !== selected && pages.some((p) => p.fullId === requested)) {
      void selectPage(requested, false);
    }
  };
  const onRegistry = (): void => { void load(); };

  return {
    mount(el: HTMLElement): void {
      root = el;
      disposed = false;
      live = true;
      navHost = el.querySelector<HTMLElement>('[data-role="settings-nav"]');
      headHost = el.querySelector<HTMLElement>('[data-role="settings-head"]');
      paneHost = el.querySelector<HTMLElement>('[data-role="settings-pane"]');
      searchInput = el.querySelector<HTMLInputElement>('.settings-search-input');
      searchInput?.addEventListener('input', onSearch);
      window.addEventListener('hashchange', onHash);
      window.addEventListener('ca:shell-registry-changed', onRegistry);
      offRefresh = host.events.on('settings.refresh', () => { void load(); });
      void load();
    },
    unmount(): void {
      disposed = true;
      live = false;
      loadSeq++;
      mountSeq++;
      unmountActive();
      for (const handle of activePanes) {
        try { handle.unmount(); } catch { /* pane isolation */ }
      }
      activePanes = [];
      offRefresh?.();
      offRefresh = null;
      searchInput?.removeEventListener('input', onSearch);
      window.removeEventListener('hashchange', onHash);
      window.removeEventListener('ca:shell-registry-changed', onRegistry);
      host.shell.clearContext('settings');
      root = null;
      navHost = null;
      headHost = null;
      paneHost = null;
      searchInput = null;
    },
  };
}

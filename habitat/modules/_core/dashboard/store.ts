import type { ModuleHostApi, ModuleStore } from 'ca:host';

// The Desktop (formerly the Dashboard) — Constellation OS Item 3 (0.110.0).
// A protected homepage: layout schema v2 supports multiple widget instances
// with stable ids and per-instance config, responsive spans, companion-app
// navigation, and pinned application shortcuts. Every mutation remains
// explicit (edit mode Save), validated server-side, and versioned through
// the private layer so Time Travel keeps the pre-migration v1 record.

interface WidgetConfigField {
  key: string; label: string; type: 'text' | 'textarea' | 'toggle' | 'select' | 'number';
  default?: string | number | boolean; options?: string[]; placeholder?: string; description?: string;
}
interface RegistryEntry {
  type: string; title: string; description: string; icon: string; spans: number[];
  multiple: boolean; config: WidgetConfigField[]; companion: boolean; app: string | null;
}
interface WidgetPlacement {
  instance: string; type: string; span: number; hidden?: boolean; config?: Record<string, unknown>;
}
interface DesktopShortcut { id: string; app: string; title?: string; pinned?: boolean }
interface DesktopLayout { version: 2; widgets: WidgetPlacement[]; shortcuts: DesktopShortcut[] }
interface LayoutResponse { ok: boolean; layout: DesktopLayout; registry: RegistryEntry[]; error?: string }
interface AppOption { id: string; title: string; icon: string; description: string }
interface ModuleRow { id: string; title: string; icon: string; description: string; status: string; shell?: { application?: boolean } }

const cloneLayout = (l: DesktopLayout): DesktopLayout => ({
  version: 2,
  widgets: l.widgets.map((w) => ({ instance: w.instance, type: w.type, span: w.span, ...(w.hidden !== undefined ? { hidden: w.hidden } : {}), ...(w.config ? { config: { ...w.config } } : {}) })),
  shortcuts: l.shortcuts.map((s) => ({ ...s })),
});

export function createStore(host: ModuleHostApi): ModuleStore {
  let root: HTMLElement | null = null;
  let layout: DesktopLayout = { version: 2, widgets: [], shortcuts: [] };
  let registry: RegistryEntry[] = [];
  let apps: AppOption[] = [];
  let editing = false;
  let working: DesktopLayout | null = null;
  let pickerOpen = false;
  let configInstance: string | null = null;
  let note = '';
  let busy = false;
  let disposed = false;
  let dragInstance: string | null = null;
  let renderSeq = 0;

  const byType = (): Map<string, RegistryEntry> => new Map(registry.map((r) => [r.type, r]));
  const appsById = (): Map<string, AppOption> => new Map(apps.map((a) => [a.id, a]));
  const ownerId = (type: string): string => type.split(':')[0] ?? type;

  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  };

  const effectiveConfig = (decl: RegistryEntry, cfg?: Record<string, unknown>): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const field of decl.config) {
      if (field.default !== undefined) out[field.key] = field.default;
      if (cfg && cfg[field.key] !== undefined) out[field.key] = cfg[field.key];
    }
    return out;
  };

  const uniqueInstance = (base: string, scope: DesktopLayout): string => {
    const clean = base.replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'widget';
    const used = new Set([...scope.widgets.map((w) => w.instance), ...scope.shortcuts.map((s) => s.id)]);
    let id = clean;
    for (let n = 2; used.has(id); n++) id = `${clean}-${n}`;
    return id;
  };

  const setNote = (text: string): void => {
    note = text;
    const noteEl = root?.querySelector('[data-role="note"]') as HTMLElement | null;
    if (noteEl) {
      noteEl.hidden = !note;
      noteEl.textContent = note;
    }
  };

  async function loadApps(): Promise<void> {
    try {
      const res = await host.api.modules() as ModuleRow[];
      apps = res
        .filter((m) => m.status === 'loaded' && m.shell?.application)
        .map((m) => ({ id: m.id, title: m.title, icon: m.icon || 'apps', description: m.description || '' }))
        .sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }));
    } catch { /* app shortcuts still show their stored ids */ }
  }

  async function load(): Promise<void> {
    try {
      const [res] = await Promise.all([
        host.api.get('/api/dashboard/layout') as Promise<LayoutResponse>,
        loadApps(),
      ]);
      if (disposed) return;
      layout = res.layout;
      registry = res.registry ?? [];
      if (editing) working = cloneLayout(layout);
      renderAll();
    } catch (err) {
      if (disposed) return;
      setNote(`Desktop could not load — ${err instanceof Error ? err.message : 'unknown error'}`);
      renderAll();
    }
  }

  function syncChrome(): void {
    if (!root) return;
    const toolbar = root.querySelector('[data-role="toolbar"]') as HTMLElement | null;
    const editbar = root.querySelector('[data-role="editbar"]') as HTMLElement | null;
    if (toolbar) toolbar.hidden = editing;
    if (editbar) editbar.hidden = !editing;
    const dashRoot = root.querySelector('.dashboard-root');
    dashRoot?.classList.toggle('dash-editing', editing);
    const noteEl = root.querySelector('[data-role="note"]') as HTMLElement | null;
    if (noteEl) { noteEl.hidden = !note; noteEl.textContent = note; }
  }

  function buildConfigPanel(decl: RegistryEntry, placement: WidgetPlacement): HTMLElement {
    const panel = el('div', 'dash-config-panel');
    const head = el('div', 'dash-config-head');
    head.append(el('strong', '', `${decl.title} settings`), el('span', 'muted', placement.instance));
    panel.appendChild(head);
    const values = effectiveConfig(decl, placement.config);
    for (const field of decl.config) {
      const row = el('label', 'dash-config-field');
      const label = el('span', 'dash-config-label', field.label);
      row.appendChild(label);
      let input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
      if (field.type === 'textarea') {
        const ta = el('textarea');
        ta.rows = 2;
        if (field.placeholder) ta.placeholder = field.placeholder;
        ta.value = String(values[field.key] ?? '');
        input = ta;
      } else if (field.type === 'select') {
        const sel = el('select');
        for (const opt of field.options ?? []) {
          const o = el('option', '', opt);
          o.value = opt;
          sel.appendChild(o);
        }
        sel.value = String(values[field.key] ?? field.options?.[0] ?? '');
        input = sel;
      } else if (field.type === 'toggle') {
        const cb = el('input');
        cb.type = 'checkbox';
        cb.checked = values[field.key] === true;
        input = cb;
      } else if (field.type === 'number') {
        const num = el('input');
        num.type = 'number';
        num.value = String(values[field.key] ?? 0);
        input = num;
      } else {
        const text = el('input');
        text.type = 'text';
        if (field.placeholder) text.placeholder = field.placeholder;
        text.value = String(values[field.key] ?? '');
        input = text;
      }
      input.dataset.configKey = field.key;
      input.dataset.configType = field.type;
      row.appendChild(input);
      if (field.description) row.appendChild(el('small', 'muted', field.description));
      panel.appendChild(row);
    }
    const done = el('button', 'dash-tool-btn', 'Done');
    done.type = 'button';
    done.dataset.action = 'close-config';
    panel.appendChild(done);
    return panel;
  }

  function wireCellDrag(cell: HTMLElement, instance: string): void {
    const handle = cell.querySelector('[data-drag-handle]') as HTMLElement | null;
    if (!handle) return;
    handle.addEventListener('dragstart', (ev) => {
      dragInstance = instance;
      cell.classList.add('dash-dragging');
      (ev as DragEvent).dataTransfer?.setData('text/plain', instance);
      if ((ev as DragEvent).dataTransfer) (ev as DragEvent).dataTransfer!.effectAllowed = 'move';
    });
    handle.addEventListener('dragend', () => {
      dragInstance = null;
      cell.classList.remove('dash-dragging');
    });
    cell.addEventListener('dragover', (ev) => {
      if (!dragInstance || dragInstance === instance) return;
      ev.preventDefault();
      cell.classList.add('dash-drag-over');
    });
    cell.addEventListener('dragleave', () => { cell.classList.remove('dash-drag-over'); });
    cell.addEventListener('drop', (ev) => {
      ev.preventDefault();
      cell.classList.remove('dash-drag-over');
      if (!dragInstance || !working || dragInstance === instance) return;
      const from = working.widgets.findIndex((w) => w.instance === dragInstance);
      const to = working.widgets.findIndex((w) => w.instance === instance);
      if (from < 0 || to < 0) return;
      const [moved] = working.widgets.splice(from, 1);
      working.widgets.splice(to, 0, moved);
      dragInstance = null;
      renderAll();
    });
  }

  function renderGrid(view: DesktopLayout): void {
    if (!root) return;
    const grid = root.querySelector('[data-role="grid"]') as HTMLElement | null;
    if (!grid) return;
    const reg = byType();
    grid.replaceChildren();
    let rendered = 0;
    for (const placement of view.widgets) {
      if (placement.hidden && !editing) continue;
      const decl = reg.get(placement.type);
      const cell = el('section', `dash-tile dash-span-${placement.span}`);
      cell.dataset.instance = placement.instance;
      cell.dataset.type = placement.type;
      if (editing) {
        if (placement.hidden) cell.classList.add('dash-tile-hidden');
        const tools = el('div', 'dash-tile-tools');
        const handle = el('button', 'dash-tile-handle');
        handle.type = 'button';
        handle.draggable = true;
        handle.title = 'Drag to reorder';
        handle.dataset.dragHandle = '1';
        handle.appendChild(el('span', 'material-symbols-outlined', 'drag_indicator'));
        tools.appendChild(handle);
        const label = el('span', 'dash-tile-name', decl ? decl.title : placement.type);
        label.title = `${placement.type} · ${placement.instance}`;
        tools.appendChild(label);
        if (decl && decl.multiple !== false && working) {
          const dup = el('button', 'dash-tile-tool', 'Duplicate');
          dup.type = 'button';
          dup.dataset.action = 'duplicate';
          dup.dataset.instance = placement.instance;
          tools.appendChild(dup);
        }
        if (decl && decl.config.length) {
          const cfg = el('button', 'dash-tile-tool', configInstance === placement.instance ? 'Close config' : 'Configure');
          cfg.type = 'button';
          cfg.dataset.action = 'config';
          cfg.dataset.instance = placement.instance;
          tools.appendChild(cfg);
        }
        const span = el('button', 'dash-tile-tool', `Span ${placement.span}`);
        span.type = 'button';
        span.dataset.action = 'cycle-span';
        span.dataset.instance = placement.instance;
        span.title = decl ? `Allowed spans: ${decl.spans.join(', ')}` : 'Change span';
        tools.appendChild(span);
        const hide = el('button', 'dash-tile-tool', placement.hidden ? 'Show' : 'Hide');
        hide.type = 'button';
        hide.dataset.action = 'toggle-hidden';
        hide.dataset.instance = placement.instance;
        tools.appendChild(hide);
        const remove = el('button', 'dash-tile-tool dash-tile-remove', 'Remove');
        remove.type = 'button';
        remove.dataset.action = 'remove';
        remove.dataset.instance = placement.instance;
        tools.appendChild(remove);
        cell.appendChild(tools);
      }
      if (decl && decl.companion && decl.app) {
        const open = el('button', 'dash-open-app');
        open.type = 'button';
        open.dataset.action = 'open-app';
        open.dataset.app = decl.app;
        open.title = `Open ${decl.title} application`;
        open.setAttribute('aria-label', `Open ${decl.title} application`);
        open.append(el('span', 'material-symbols-outlined', 'open_in_new'), el('span', '', 'Open app'));
        cell.appendChild(open);
      }
      if (!decl) {
        const missing = el('div', 'dash-placeholder');
        missing.append(el('strong', '', 'Widget unavailable'), el('span', 'muted', placement.type), el('span', 'muted', 'Its placement is kept in the layout.'));
        cell.appendChild(missing);
        grid.appendChild(cell);
        rendered++;
        continue;
      }
      if (editing && configInstance === placement.instance && decl.config.length) {
        cell.appendChild(buildConfigPanel(decl, placement));
      }
      const body = el('div', 'dash-tile-body');
      body.dataset.tile = placement.type;
      body.dataset.widgetInstance = placement.instance;
      body.dataset.widgetTitle = decl.title;
      body.dataset.widgetApp = decl.companion && decl.app ? decl.app : '';
      body.dataset.widgetConfig = JSON.stringify(effectiveConfig(decl, placement.config));
      cell.appendChild(body);
      grid.appendChild(cell);
      if (editing) wireCellDrag(cell, placement.instance);
      rendered++;
    }
    if (!rendered && !editing) {
      const empty = el('div', 'dash-empty');
      empty.append(el('strong', '', 'Your Desktop is empty'), el('span', 'muted', 'Customize to add widgets or pin applications.'));
      grid.appendChild(empty);
    }
    const seq = ++renderSeq;
    if (grid.isConnected) {
      void host.composeTiles(grid).then(() => {
        if (disposed || seq !== renderSeq || !root) return;
        const failed = grid.querySelectorAll('[data-widget-failed]').length;
        if (failed) setNote(`${failed} widget${failed === 1 ? '' : 's'} failed to load — see the named surface${failed === 1 ? '' : 's'} in place.`);
      });
    }
  }

  function renderShortcuts(view: DesktopLayout): void {
    if (!root) return;
    const hostEl = root.querySelector('[data-role="shortcuts"]') as HTMLElement | null;
    if (!hostEl) return;
    hostEl.replaceChildren();
    const list = view.shortcuts.filter((s) => editing || s.pinned !== false);
    if (!list.length) { hostEl.hidden = true; return; }
    hostEl.hidden = false;
    const byId = appsById();
    for (const shortcut of list) {
      const app = byId.get(shortcut.app);
      const item = el('div', 'dash-shortcut');
      const open = el('button', 'dash-shortcut-btn');
      open.type = 'button';
      open.dataset.action = 'open-app';
      open.dataset.app = shortcut.app;
      open.title = app ? `Open ${shortcut.title || app.title}` : `Application unavailable: ${shortcut.app}`;
      open.append(el('span', 'material-symbols-outlined', app?.icon || 'apps'), el('span', '', shortcut.title || app?.title || shortcut.app));
      if (!app) item.classList.add('dash-shortcut-missing');
      item.appendChild(open);
      if (editing) {
        const pin = el('button', 'dash-shortcut-tool', shortcut.pinned === false ? 'Pin' : 'Unpin');
        pin.type = 'button';
        pin.dataset.action = 'toggle-shortcut-pin';
        pin.dataset.id = shortcut.id;
        const remove = el('button', 'dash-shortcut-tool dash-tile-remove', 'Remove');
        remove.type = 'button';
        remove.dataset.action = 'remove-shortcut';
        remove.dataset.id = shortcut.id;
        item.append(pin, remove);
      }
      hostEl.appendChild(item);
    }
  }

  function renderPicker(view: DesktopLayout): void {
    if (!root) return;
    const hostEl = root.querySelector('[data-role="picker"]') as HTMLElement | null;
    if (!hostEl) return;
    hostEl.replaceChildren();
    if (!editing || !pickerOpen) { hostEl.hidden = true; return; }
    hostEl.hidden = false;
    const head = el('div', 'dash-picker-head');
    const title = el('div');
    title.append(el('strong', '', 'Widget library'), el('span', 'muted', ' · Source, description, sizes, configuration; failed widgets become named surfaces in place.'));
    const close = el('button', 'dash-tool-btn', 'Close');
    close.type = 'button';
    close.dataset.action = 'add-tile';
    head.append(title, close);
    hostEl.appendChild(head);

    const widgetSection = el('div', 'dash-picker-section');
    widgetSection.appendChild(el('h3', '', 'Widgets'));
    const widgetList = el('div', 'dash-picker-list');
    for (const decl of [...registry].sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }))) {
      const count = view.widgets.filter((w) => w.type === decl.type).length;
      const disabled = decl.multiple === false && count > 0;
      const item = el('button', 'dash-picker-item');
      item.type = 'button';
      item.dataset.action = 'pick-widget';
      item.dataset.type = decl.type;
      (item as HTMLButtonElement).disabled = disabled;
      const top = el('span', 'dash-picker-top');
      top.append(el('span', 'material-symbols-outlined', decl.icon || 'widgets'), el('strong', '', decl.title));
      if (count) top.append(el('span', 'dash-picker-badge', count > 1 ? `Placed ×${count}` : 'Placed'));
      item.appendChild(top);
      item.appendChild(el('span', 'dash-picker-desc', decl.description || 'No description provided.'));
      const meta = [`Source ${ownerId(decl.type)}`, `Sizes ${decl.spans.join('/')}`, decl.multiple === false ? 'Single instance' : 'Multi-instance'];
      if (decl.config.length) meta.push(`${decl.config.length} config field${decl.config.length === 1 ? '' : 's'}`);
      if (decl.companion) meta.push('Opens its app');
      item.appendChild(el('span', 'dash-picker-meta', meta.join(' · ')));
      widgetList.appendChild(item);
    }
    if (!registry.length) widgetList.appendChild(el('p', 'muted', 'No widgets are registered by loaded modules.'));
    widgetSection.appendChild(widgetList);
    hostEl.appendChild(widgetSection);

    const appSection = el('div', 'dash-picker-section');
    appSection.appendChild(el('h3', '', 'Applications'));
    const appList = el('div', 'dash-picker-list');
    const taken = new Set(view.shortcuts.map((s) => s.app));
    for (const app of apps) {
      const item = el('button', 'dash-picker-item dash-picker-app');
      item.type = 'button';
      item.dataset.action = 'pick-shortcut';
      item.dataset.app = app.id;
      (item as HTMLButtonElement).disabled = taken.has(app.id);
      const top = el('span', 'dash-picker-top');
      top.append(el('span', 'material-symbols-outlined', app.icon || 'apps'), el('strong', '', app.title));
      if (taken.has(app.id)) top.append(el('span', 'dash-picker-badge', 'Shortcut added'));
      item.appendChild(top);
      item.appendChild(el('span', 'dash-picker-desc', app.description || 'Application shortcut.'));
      item.appendChild(el('span', 'dash-picker-meta', `Source ${app.id} · Pinned app shortcut`));
      appList.appendChild(item);
    }
    if (!apps.length) appList.appendChild(el('p', 'muted', 'No applications are loaded.'));
    appSection.appendChild(appList);
    hostEl.appendChild(appSection);
  }

  function renderAll(): void {
    if (!root) return;
    syncChrome();
    const view = editing && working ? working : layout;
    renderPicker(view);
    renderShortcuts(view);
    renderGrid(view);
  }

  function findPlacement(instance: string): WidgetPlacement | undefined {
    return working?.widgets.find((w) => w.instance === instance);
  }

  function updateConfigField(target: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement): void {
    if (!working || !configInstance) return;
    const key = target.dataset.configKey;
    if (!key) return;
    const placement = findPlacement(configInstance);
    if (!placement) return;
    const fieldType = target.dataset.configType;
    let value: string | number | boolean;
    if (fieldType === 'toggle') value = (target as HTMLInputElement).checked;
    else if (fieldType === 'number') {
      const n = Number(target.value);
      if (!Number.isFinite(n)) return;
      value = n;
    } else value = target.value;
    placement.config = { ...(placement.config ?? {}), [key]: value };
  }

  async function handleAction(action: string, target: HTMLElement): Promise<void> {
    if (busy) return;
    switch (action) {
      case 'customize':
        editing = true; working = cloneLayout(layout); pickerOpen = false; configInstance = null; setNote(''); renderAll();
        return;
      case 'cancel-edit':
        editing = false; working = null; pickerOpen = false; configInstance = null; setNote(''); renderAll();
        return;
      case 'add-tile':
        if (!editing) return;
        pickerOpen = !pickerOpen;
        renderAll();
        return;
      case 'save-edit': {
        if (!working) return;
        busy = true;
        try {
          const res = await host.api.put('/api/dashboard/layout', { layout: working }) as { ok?: boolean; layout?: DesktopLayout; error?: string };
          layout = res.layout ?? cloneLayout(working);
          editing = false; working = null; pickerOpen = false; configInstance = null;
          setNote('Desktop saved.');
          renderAll();
        } catch (err) {
          setNote(`Save failed — ${err instanceof Error ? err.message : 'unknown error'}`);
        } finally { busy = false; }
        return;
      }
      case 'restore-starter': {
        busy = true;
        try {
          const confirmed = await host.ui.confirm('Restore the starter Desktop layout? Your current layout is saved to Time Travel first.');
          if (!confirmed) return;
          const res = await host.api.post('/api/dashboard/layout/restore-starter', {}) as { ok?: boolean; layout?: DesktopLayout; error?: string };
          layout = res.layout ?? layout;
          if (editing) working = cloneLayout(layout);
          pickerOpen = false; configInstance = null;
          setNote('Starter Desktop restored (previous layout is in Time Travel).');
          renderAll();
        } catch (err) {
          setNote(`Restore failed — ${err instanceof Error ? err.message : 'unknown error'}`);
        } finally { busy = false; }
        return;
      }
      case 'pick-widget': {
        if (!working) return;
        const type = target.dataset.type ?? '';
        const decl = byType().get(type);
        if (!decl) return;
        if (decl.multiple === false && working.widgets.some((w) => w.type === type)) return;
        const base = (type.split(':')[1] ?? 'widget');
        const instance = uniqueInstance(base, working);
        const placement: WidgetPlacement = { instance, type, span: decl.spans[0] };
        if (decl.config.length) placement.config = {};
        working.widgets.push(placement);
        pickerOpen = false;
        configInstance = decl.config.length ? instance : null;
        renderAll();
        return;
      }
      case 'pick-shortcut': {
        if (!working) return;
        const appId = target.dataset.app ?? '';
        if (!appId || working.shortcuts.some((s) => s.app === appId)) return;
        const app = appsById().get(appId);
        const id = uniqueInstance(appId, working);
        working.shortcuts.push({ id, app: appId, ...(app ? {} : { title: appId }), pinned: true });
        pickerOpen = false;
        renderAll();
        return;
      }
      case 'duplicate': {
        if (!working) return;
        const instance = target.dataset.instance ?? '';
        const at = working.widgets.findIndex((w) => w.instance === instance);
        if (at < 0) return;
        const source = working.widgets[at];
        const decl = byType().get(source.type);
        if (!decl || decl.multiple === false) return;
        const copy: WidgetPlacement = { instance: uniqueInstance(source.instance, working), type: source.type, span: source.span, ...(source.hidden !== undefined ? { hidden: source.hidden } : {}), ...(source.config ? { config: { ...source.config } } : {}) };
        working.widgets.splice(at + 1, 0, copy);
        renderAll();
        return;
      }
      case 'remove':
        if (!working) return;
        {
          const instance = target.dataset.instance ?? '';
          const at = working.widgets.findIndex((w) => w.instance === instance);
          if (at < 0) return;
          working.widgets.splice(at, 1);
          if (configInstance === instance) configInstance = null;
          renderAll();
        }
        return;
      case 'cycle-span': {
        if (!working) return;
        const placement = findPlacement(target.dataset.instance ?? '');
        if (!placement) return;
        const decl = byType().get(placement.type);
        if (!decl) return;
        const i = decl.spans.indexOf(placement.span);
        placement.span = decl.spans[(i + 1) % decl.spans.length];
        renderAll();
        return;
      }
      case 'toggle-hidden': {
        if (!working) return;
        const placement = findPlacement(target.dataset.instance ?? '');
        if (!placement) return;
        placement.hidden = !placement.hidden;
        renderAll();
        return;
      }
      case 'config':
        configInstance = configInstance === (target.dataset.instance ?? '') ? null : (target.dataset.instance ?? null);
        renderAll();
        return;
      case 'close-config':
        configInstance = null;
        renderAll();
        return;
      case 'toggle-shortcut-pin': {
        if (!working) return;
        const shortcut = working.shortcuts.find((s) => s.id === (target.dataset.id ?? ''));
        if (!shortcut) return;
        shortcut.pinned = shortcut.pinned === false;
        renderAll();
        return;
      }
      case 'remove-shortcut': {
        if (!working) return;
        const at = working.shortcuts.findIndex((s) => s.id === (target.dataset.id ?? ''));
        if (at < 0) return;
        working.shortcuts.splice(at, 1);
        renderAll();
        return;
      }
      case 'open-app': {
        const appId = target.dataset.app ?? '';
        if (appId) { try { await host.shell.openApp(appId); } catch { /* no navigation on failure */ } }
        return;
      }
      default:
        return;
    }
  }

  const onClick = (ev: Event): void => {
    if (!root) return;
    const target = (ev.target as HTMLElement).closest('[data-action]') as HTMLElement | null;
    if (!target || !root.contains(target)) return;
    void handleAction(target.dataset.action ?? '', target);
  };
  const onFieldChange = (ev: Event): void => {
    const target = ev.target as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null;
    if (!target || !target.dataset?.configKey) return;
    updateConfigField(target);
  };
  const onWelcome = (): void => { void load(); };

  return {
    async mount(target: HTMLElement): Promise<void> {
      root = target;
      disposed = false;
      root.addEventListener('click', onClick);
      root.addEventListener('input', onFieldChange);
      root.addEventListener('change', onFieldChange);
      window.addEventListener('ca2-welcome-changed', onWelcome);
      await load();
    },
    unmount(): void {
      disposed = true;
      if (root) {
        root.removeEventListener('click', onClick);
        root.removeEventListener('input', onFieldChange);
        root.removeEventListener('change', onFieldChange);
      }
      window.removeEventListener('ca2-welcome-changed', onWelcome);
      root = null;
      working = null;
    },
  };
}

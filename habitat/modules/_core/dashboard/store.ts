import type { ModuleHostApi, ModuleStore } from 'ca:host';

// The dashboard canvas (Dashboard Makeover Steps 3+5): the homepage
// is a grid of tiles placed by the layout record (GET /api/dashboard/
// layout), not a hardcoded composition. Each placement becomes a
// .dash-tile placeholder carrying data-tile="<author>/<name>:<tileId>"
// and the host composes the owning module's fragment into it (panel
// stores included).
//
// Edit mode (Step 5) is deliberately explicit — the homepage is not a
// disposable space: Customize opens it, changes accumulate in a
// working copy, Save writes the record (one versioning commit),
// Cancel discards. Restore-starter is a confirmed server action and,
// like every layout write, is itself a commit Time Travel can undo.
// There is no delete-dashboard verb anywhere, by design.

interface TilePlacement { instance: string; type: string; span: number; hidden?: boolean }
interface RegistryEntry { type: string; title: string; icon: string; spans: number[] }
interface LayoutBody { version: 1; tiles: TilePlacement[] }
interface LayoutResponse { ok: boolean; layout: LayoutBody; registry: RegistryEntry[]; error?: string }

export function createStore(host: ModuleHostApi): ModuleStore {
  let root: HTMLElement | null = null;
  let serverTiles: TilePlacement[] = [];
  let registry = new Map<string, RegistryEntry>();
  let editing = false;
  let working: TilePlacement[] | null = null;
  let pickerOpen = false;
  let restoreArmed = false;
  let restoreTimer: ReturnType<typeof setTimeout> | null = null;

  const $ = <T extends HTMLElement = HTMLElement>(sel: string) => root?.querySelector<T>(sel) ?? null;

  const note = (msg: string | null) => {
    const el = $('[data-role="note"]');
    if (!el) return;
    el.hidden = !msg;
    el.textContent = msg ?? '';
  };

  async function load(): Promise<boolean> {
    try {
      const data = await host.api.get<LayoutResponse>('/api/dashboard/layout');
      if (!data.ok) { note(data.error ?? 'The dashboard layout could not be loaded.'); return false; }
      serverTiles = data.layout.tiles;
      registry = new Map(data.registry.map((r) => [r.type, r]));
      note(null);
      return true;
    } catch (err) {
      note(`The dashboard layout could not be loaded: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }

  function tileCell(t: TilePlacement, forEdit: boolean): HTMLElement {
    const cell = document.createElement('section');
    cell.className = `dash-tile dash-span-${t.span}`;
    cell.dataset.instance = t.instance;
    const decl = registry.get(t.type);
    if (forEdit) cell.appendChild(toolsBar(t, decl));
    if (t.hidden) {
      cell.classList.add('dash-tile-hidden');
      if (forEdit) {
        const ph = document.createElement('p');
        ph.className = 'dash-tile-loading';
        ph.textContent = `${decl?.title ?? t.type} — hidden`;
        cell.appendChild(ph);
      }
      return cell;
    }
    if (!decl) {
      // The type's module is gone or not loaded: a named placeholder,
      // never a hole and never a broken page. The placement stays in
      // the layout (edit mode can remove it deliberately).
      cell.classList.add('dash-tile-missing');
      const label = document.createElement('p');
      label.className = 'dash-tile-missing-label';
      label.textContent = `Tile unavailable: ${t.type} — its module is not loaded. The placement is kept in your layout.`;
      cell.appendChild(label);
      return cell;
    }
    // The fragment composes into an inner body element, never the
    // cell itself: composeTiles replaces the slot's children, and in
    // edit mode the cell also carries the tools bar.
    const body = document.createElement('div');
    body.className = 'dash-tile-body';
    body.setAttribute('data-tile', t.type);
    const ph = document.createElement('p');
    ph.className = 'dash-tile-loading';
    ph.textContent = decl.title;
    body.appendChild(ph);
    cell.appendChild(body);
    return cell;
  }

  function icon(name: string): HTMLElement {
    const s = document.createElement('span');
    s.className = 'material-symbols-outlined';
    s.textContent = name;
    return s;
  }

  function toolBtn(action: string, iconName: string, label: string, instance: string): HTMLButtonElement {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'dash-tool-btn';
    b.dataset.action = action;
    b.dataset.instance = instance;
    b.append(icon(iconName), document.createTextNode(label));
    return b;
  }

  function toolsBar(t: TilePlacement, decl: RegistryEntry | undefined): HTMLElement {
    const bar = document.createElement('div');
    bar.className = 'dash-tile-tools';
    const drag = toolBtn('drag', 'drag_indicator', '', t.instance);
    drag.classList.add('dash-tile-drag');
    drag.title = 'Drag to reorder';
    const name = document.createElement('span');
    name.className = 'dash-tile-name';
    name.textContent = decl?.title ?? t.type;
    bar.append(drag, name);
    if (decl && decl.spans.length > 1) {
      bar.appendChild(toolBtn('span', 'grid_view', `Span ${t.span}`, t.instance));
    }
    bar.appendChild(toolBtn('hide', t.hidden ? 'visibility' : 'visibility_off', t.hidden ? 'Show' : 'Hide', t.instance));
    bar.appendChild(toolBtn('remove', 'close', 'Remove', t.instance));
    return bar;
  }

  async function renderGrid(tiles: TilePlacement[], forEdit: boolean): Promise<void> {
    const grid = $('[data-role="grid"]');
    if (!grid || !root) return;
    root.classList.toggle('dash-editing', forEdit);
    grid.replaceChildren();
    for (const t of tiles) grid.appendChild(tileCell(t, forEdit));
    await host.composeTiles(grid);
    if (forEdit) wireDrag(grid);
  }

  async function renderView(): Promise<void> {
    syncChrome();
    await renderGrid(serverTiles.filter((t) => !t.hidden), false);
  }

  async function renderEdit(): Promise<void> {
    syncChrome();
    renderPicker();
    await renderGrid(working ?? [], true);
  }

  function syncChrome(): void {
    const toolbar = $('[data-role="toolbar"]');
    const editbar = $('[data-role="editbar"]');
    if (toolbar) toolbar.hidden = editing;
    if (editbar) editbar.hidden = !editing;
    if (!editing) { pickerOpen = false; renderPicker(); }
  }

  function renderPicker(): void {
    const picker = $('[data-role="picker"]');
    if (!picker) return;
    picker.hidden = !(editing && pickerOpen);
    if (picker.hidden) { picker.replaceChildren(); return; }
    const placed = new Set((working ?? []).map((t) => t.type));
    const available = [...registry.values()].filter((r) => !placed.has(r.type));
    picker.replaceChildren();
    if (!available.length) {
      const p = document.createElement('p');
      p.className = 'dash-picker-empty';
      p.textContent = 'Every registered tile is already on your homepage.';
      picker.appendChild(p);
      return;
    }
    for (const r of available) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'dash-picker-item';
      b.dataset.action = 'pick';
      b.dataset.type = r.type;
      if (r.icon) b.appendChild(icon(r.icon));
      b.appendChild(document.createTextNode(`${r.title} — ${r.type}`));
      picker.appendChild(b);
    }
  }

  // ---- drag reorder (HTML5 DnD; the handle arms the cell) ----
  let dragInstance: string | null = null;
  function wireDrag(grid: HTMLElement): void {
    for (const cell of [...grid.querySelectorAll<HTMLElement>('.dash-tile')]) {
      const instance = cell.dataset.instance ?? '';
      const handle = cell.querySelector<HTMLElement>('[data-action="drag"]');
      handle?.addEventListener('pointerdown', () => { cell.draggable = true; });
      cell.addEventListener('dragstart', (e) => {
        dragInstance = instance;
        if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
      });
      cell.addEventListener('dragend', () => {
        cell.draggable = false;
        dragInstance = null;
        grid.querySelectorAll('.dash-tile-drop-before').forEach((c) => c.classList.remove('dash-tile-drop-before'));
      });
      cell.addEventListener('dragover', (e) => {
        if (!dragInstance || dragInstance === instance) return;
        e.preventDefault();
        grid.querySelectorAll('.dash-tile-drop-before').forEach((c) => c.classList.remove('dash-tile-drop-before'));
        cell.classList.add('dash-tile-drop-before');
      });
      cell.addEventListener('drop', (e) => {
        e.preventDefault();
        if (!dragInstance || !working || dragInstance === instance) return;
        const from = working.findIndex((t) => t.instance === dragInstance);
        const to = working.findIndex((t) => t.instance === instance);
        if (from < 0 || to < 0) return;
        const [moved] = working.splice(from, 1);
        working.splice(to, 0, moved);
        void renderEdit();
      });
    }
  }

  function disarmRestore(): void {
    restoreArmed = false;
    if (restoreTimer) { clearTimeout(restoreTimer); restoreTimer = null; }
    const b = root?.querySelector<HTMLButtonElement>('[data-action="restore-starter"]');
    if (b) b.lastChild!.textContent = 'Restore starter';
  }

  async function onAction(action: string, el: HTMLElement): Promise<void> {
    if (action === 'customize') {
      working = serverTiles.map((t) => ({ ...t }));
      editing = true;
      pickerOpen = false;
      await renderEdit();
      return;
    }
    if (action === 'cancel-edit') {
      working = null;
      editing = false;
      disarmRestore();
      await renderView();
      return;
    }
    if (action === 'save-edit') {
      if (!working) return;
      try {
        const res = await host.api.put<LayoutResponse>('/api/dashboard/layout', { layout: { version: 1, tiles: working } });
        if (!res.ok) { note(res.error ?? 'Save failed.'); return; }
        serverTiles = res.layout.tiles;
        working = null;
        editing = false;
        disarmRestore();
        host.toast('Homepage saved', 'success');
        await renderView();
      } catch (err) {
        note(`Save failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      return;
    }
    if (action === 'add-tile') {
      pickerOpen = !pickerOpen;
      renderPicker();
      return;
    }
    if (action === 'pick') {
      const type = el.dataset.type ?? '';
      const decl = registry.get(type);
      if (!decl || !working) return;
      const tileId = type.split(':')[1] ?? 'tile';
      let instance = tileId;
      for (let n = 2; working.some((t) => t.instance === instance); n++) instance = `${tileId}-${n}`;
      working.push({ instance, type, span: decl.spans[0] });
      pickerOpen = false;
      await renderEdit();
      return;
    }
    if (action === 'restore-starter') {
      if (!restoreArmed) {
        restoreArmed = true;
        el.lastChild!.textContent = 'Confirm restore?';
        restoreTimer = setTimeout(disarmRestore, 3500);
        return;
      }
      disarmRestore();
      try {
        const res = await host.api.post<LayoutResponse>('/api/dashboard/layout/restore-starter', {});
        if (!res.ok) { note(res.error ?? 'Restore failed.'); return; }
        serverTiles = res.layout.tiles;
        working = null;
        editing = false;
        host.toast('Starter layout restored — Time Travel can undo this', 'success');
        await renderView();
      } catch (err) {
        note(`Restore failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      return;
    }
    // Per-tile edit actions.
    const instance = el.dataset.instance ?? '';
    if (!working) return;
    const at = working.findIndex((t) => t.instance === instance);
    if (at < 0) return;
    if (action === 'remove') {
      working.splice(at, 1);
      await renderEdit();
    } else if (action === 'hide') {
      working[at].hidden = !working[at].hidden;
      await renderEdit();
    } else if (action === 'span') {
      const decl = registry.get(working[at].type);
      if (!decl) return;
      const idx = decl.spans.indexOf(working[at].span);
      working[at].span = decl.spans[(idx + 1) % decl.spans.length];
      // Span is a class on the cell; no recomposition needed.
      const cell = root?.querySelector<HTMLElement>(`.dash-tile[data-instance="${instance}"]`);
      if (cell) {
        cell.className = cell.className.replace(/dash-span-\d/, `dash-span-${working[at].span}`);
        const label = el.lastChild;
        if (label) label.textContent = `Span ${working[at].span}`;
      }
    }
  }

  // The welcome tile's dismiss/restore speaks this event (the
  // dashboard-welcome module owns the name); a hidden-flag change
  // re-renders the canvas so the tile appears/disappears in place.
  const onWelcome = (): void => {
    if (editing) return;
    void (async () => { if (await load()) await renderView(); })();
  };

  return {
    async mount(el: HTMLElement) {
      root = el;
      root.addEventListener('click', (e) => {
        const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-action]');
        if (!btn || !root?.contains(btn)) return;
        void onAction(btn.dataset.action ?? '', btn);
      });
      window.addEventListener('ca2-welcome-changed', onWelcome);
      if (await load()) await renderView();
      else syncChrome();
    },
    unmount() {
      window.removeEventListener('ca2-welcome-changed', onWelcome);
      disarmRestore();
      root = null;
    },
  };
}

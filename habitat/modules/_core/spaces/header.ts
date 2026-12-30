import type { ModuleHostApi, ModuleStore } from 'ca:host';
import { buildCenteredFirstFitLayout, positionToToken, sizeToToken, normalizeWidgetSize } from './layout.js';
import { SPACE_CHANGED_EVENT } from './events.js';

// The space's own header cluster (Fidelity Step 5): v1 injected these
// controls into the shell topbar on the spaces route — Back, the
// config toggle (display title + icon in the space's color) opening
// the config popover (name, icon/color selector, agent instructions
// with autosave), and the Share / Rearrange / Clear actions. In 2.0
// the cluster is a bar_start contribution that only shows on the
// spaces route; the canvas itself stays canvas-only. Changes ride the
// spaces API (the admin's own hands) and announce themselves on
// SPACE_CHANGED_EVENT so the canvas re-reads the record.

interface SpaceFull {
  id: string; title: string; icon: string; color: string; instructions: string;
  widgets: { id: string }[];
  layout: Record<string, { position?: string; size?: string; minimized?: boolean }>;
  focused?: string | null;
  mode?: 'canvas' | 'focus' | 'tiling';
  surfaces?: { instance: string }[];
}

function iconEl(name: string): HTMLElement {
  const i = document.createElement('x-icon');
  i.textContent = name;
  return i;
}
function isSafeColor(value: string): boolean { return /^#[0-9a-fA-F]{3,8}$/.test(value); }

export function createStore(host: ModuleHostApi): ModuleStore {
  let root: HTMLElement | null = null;
  let space: SpaceFull | null = null;
  let popover: HTMLElement | null = null;
  let disposed = false;
  let offSpace: (() => void) | null = null;

  function onSpacesRoute(): boolean {
    return location.hash.startsWith('#/m/_core/spaces');
  }
  function routeSpaceId(): string | null {
    const m = /[?&]space=([a-z0-9][a-z0-9-_]*)/.exec(location.hash);
    if (m) return m[1];
    try { return host.shell.activeSpace()?.id ?? localStorage.getItem('ca2-space'); } catch { return null; }
  }

  // While a space is open, v1's pill carries the space controls
  // INSTEAD of the dashboard's bar_start furniture (New Space, the
  // Welcome toggle). 0.109.0: the bar-open state is owned by typed
  // host.shell space state — no DOM lookup of the Menu Bar.
  function setBarOpen(open: boolean): void {
    host.shell.setSpaceOpen(open);
  }

  async function load(): Promise<void> {
    if (!root) return;
    if (!onSpacesRoute()) { root.hidden = true; setBarOpen(false); return; }
    const id = routeSpaceId();
    if (!id) { root.hidden = true; setBarOpen(false); return; }
    try {
      const res = await host.api.get(`/api/spaces/${id}`) as { space: SpaceFull };
      if (disposed) return;
      space = res.space;
      root.hidden = false;
      setBarOpen(true);
      paint();
    } catch { root.hidden = true; setBarOpen(false); }
  }

  function closePopover(): void { popover?.remove(); popover = null; }

  function paint(): void {
    if (!root || !space) return;
    const s = space;
    root.replaceChildren();

    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'spaces-header-btn';
    back.title = 'Back to dashboard';
    back.append(iconEl('arrow_back'), document.createTextNode('Back'));
    back.addEventListener('click', () => host.navigate('#/'));

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'spaces-header-toggle';
    toggle.title = 'Space settings';
    const tIcon = document.createElement('span');
    tIcon.className = 'spaces-header-toggle-icon';
    if (isSafeColor(s.color)) tIcon.style.color = s.color;
    tIcon.appendChild(iconEl(s.icon || 'space_dashboard'));
    const tLabel = document.createElement('span');
    tLabel.className = 'spaces-header-toggle-label';
    tLabel.textContent = s.title || 'Untitled';
    toggle.append(tIcon, tLabel, iconEl('expand_more'));
    toggle.addEventListener('click', () => { if (popover) closePopover(); else openPopover(); });

    const share = document.createElement('button');
    share.type = 'button';
    share.className = 'spaces-header-btn';
    share.title = 'Copy a link to this space';
    share.append(iconEl('share'), document.createTextNode('Share'));
    share.addEventListener('click', () => {
      const params = new URLSearchParams();
      params.set('space', s.id);
      if (s.focused) params.set('surface', s.focused);
      if (s.mode && s.mode !== 'canvas') params.set('mode', s.mode);
      const link = `${location.origin}${location.pathname}#/m/_core/spaces?${params.toString()}`;
      void navigator.clipboard?.writeText(link)
        .then(() => host.toast('Link to this space copied.', 'success'))
        .catch(() => host.toast('Copy failed — the link is in the address bar when the space is open.', 'error'));
    });

    // Export (Fidelity Step 7): the space folder as a ZIP, through the
    // file door — the pair to Import on the dashboard.
    const exp = document.createElement('button');
    exp.type = 'button';
    exp.className = 'spaces-header-btn';
    exp.title = 'Download this space as a ZIP';
    exp.append(iconEl('download'), document.createTextNode('Export'));
    exp.addEventListener('click', () => {
      void host.api.download(`/api/files/download?path=${encodeURIComponent(`spaces/${s.id}`)}`, `${s.id}.zip`)
        .then(() => host.toast('Space export downloaded.', 'success'))
        .catch(() => host.toast('Export failed.', 'error'));
    });

    const rearrange = document.createElement('button');
    rearrange.type = 'button';
    rearrange.className = 'spaces-header-btn';
    rearrange.title = 'Rearrange widgets into a centered layout';
    rearrange.append(iconEl('dashboard_customize'), document.createTextNode('Rearrange'));
    rearrange.addEventListener('click', () => { void doRearrange(); });

    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'spaces-header-btn';
    clear.title = 'Remove all widgets from this space';
    clear.append(iconEl('clear_all'), document.createTextNode('Clear'));
    let clearArmed = false;
    clear.addEventListener('click', () => {
      if (!clearArmed) {
        clearArmed = true;
        clear.classList.add('is-armed');
        clear.lastChild!.textContent = 'Confirm clear';
        window.setTimeout(() => { clearArmed = false; clear.classList.remove('is-armed'); const l = clear.lastChild; if (l) l.textContent = 'Clear'; }, 3000);
        return;
      }
      void (async () => {
        try {
          for (const w of [...s.widgets]) await host.api.del(`/api/spaces/${s.id}/widgets/${w.id}`);
          host.toast('Space cleared.', 'success');
          host.events.emit(SPACE_CHANGED_EVENT, { id: s.id, reload: true, resetCamera: true });
          await load();
        } catch (err) { host.toast(`Clear failed — ${err instanceof Error ? err.message : 'unknown error'}`, 'error'); }
      })();
    });

    root.append(back, toggle, share, rearrange, clear);
  }

  async function doRearrange(): Promise<void> {
    if (!space) return;
    const s = space;
    try {
      const tokens: Record<string, string> = {};
      const sizes: Record<string, unknown> = {};
      for (const w of s.widgets) { tokens[w.id] = sizeToToken(normalizeWidgetSize(s.layout[w.id]?.size)); sizes[w.id] = s.layout[w.id]?.size; }
      const viewportCols = Math.max(4, Math.floor(window.innerWidth / (5.6 * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16))));
      const { positions } = buildCenteredFirstFitLayout({ viewportCols, widgetIds: s.widgets.map((w) => w.id), widgetSizes: sizes });
      const record: Record<string, { position: string; size: string; minimized?: boolean }> = {};
      for (const w of s.widgets) {
        if (!positions[w.id]) continue;
        record[w.id] = { position: positionToToken(positions[w.id]), size: tokens[w.id], ...(s.layout[w.id]?.minimized ? { minimized: true } : {}) };
      }
      await host.api.post(`/api/spaces/${s.id}/layout`, { layout: record });
      host.toast('Widgets rearranged.', 'success');
      host.events.emit(SPACE_CHANGED_EVENT, { id: s.id, reload: true, resetCamera: true });
    } catch (err) { host.toast(`Rearrange failed — ${err instanceof Error ? err.message : 'unknown error'}`, 'error'); }
  }

  function openPopover(): void {
    if (!root || !space) return;
    closePopover();
    const s = space;
    popover = document.createElement('div');
    popover.className = 'spaces-config-popover';

    const nameLabel = document.createElement('label');
    nameLabel.className = 'spaces-config-label';
    nameLabel.textContent = 'Space Name';
    const nameInput = document.createElement('input');
    nameInput.className = 'spaces-config-input';
    nameInput.type = 'text';
    nameInput.value = s.title;
    nameInput.placeholder = 'Untitled';
    nameInput.addEventListener('change', () => {
      const title = nameInput.value.trim();
      void (async () => {
        const res = await host.api.post(`/api/spaces/${s.id}`, { title }) as { space: SpaceFull };
        space = res.space;
        paint();
        host.toast('Space renamed.', 'success');
      })().catch((err) => host.toast(`Rename failed — ${err instanceof Error ? err.message : 'unknown error'}`, 'error'));
    });

    const metaLabel = document.createElement('label');
    metaLabel.className = 'spaces-config-label';
    metaLabel.textContent = 'Icon & color';
    const metaRow = document.createElement('div');
    metaRow.className = 'spaces-config-meta-row';
    const iconInput = document.createElement('input');
    iconInput.className = 'spaces-config-input spaces-config-icon-input';
    iconInput.type = 'text';
    iconInput.value = s.icon;
    iconInput.placeholder = 'space_dashboard';
    iconInput.title = 'Material Symbols icon name';
    const colorInput = document.createElement('input');
    colorInput.className = 'spaces-config-color';
    colorInput.type = 'color';
    colorInput.value = isSafeColor(s.color) ? s.color : '#94bcff';
    const applyMeta = document.createElement('button');
    applyMeta.type = 'button';
    applyMeta.className = 'spaces-config-apply';
    applyMeta.textContent = 'Apply';
    applyMeta.addEventListener('click', () => {
      void (async () => {
        const res = await host.api.post(`/api/spaces/${s.id}`, { icon: iconInput.value.trim() || 'space_dashboard', color: colorInput.value }) as { space: SpaceFull };
        space = res.space;
        paint();
        host.toast('Icon and color saved.', 'success');
      })().catch((err) => host.toast(`Save failed — ${err instanceof Error ? err.message : 'unknown error'}`, 'error'));
    });
    metaRow.append(iconInput, colorInput, applyMeta);

    const insLabel = document.createElement('label');
    insLabel.className = 'spaces-config-label';
    insLabel.textContent = 'Agent Instructions';
    const insHint = document.createElement('p');
    insHint.className = 'spaces-config-hint';
    insHint.textContent = 'Add space-specific instructions for the Constellation Agent. They ride this space\u2019s turns.';
    const insArea = document.createElement('textarea');
    insArea.className = 'spaces-config-textarea';
    insArea.rows = 10;
    insArea.value = s.instructions;
    let insTimer: number | undefined;
    const saveIns = (): void => {
      const text = insArea.value;
      void (async () => {
        const res = await host.api.post(`/api/spaces/${s.id}`, { instructions: text }) as { space: SpaceFull };
        space = res.space;
      })().catch((err) => host.toast(`Instructions not saved — ${err instanceof Error ? err.message : 'unknown error'}`, 'error'));
    };
    insArea.addEventListener('input', () => { window.clearTimeout(insTimer); insTimer = window.setTimeout(saveIns, 700); });
    insArea.addEventListener('blur', () => { window.clearTimeout(insTimer); saveIns(); });

    const foot = document.createElement('div');
    foot.className = 'spaces-config-foot';
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'spaces-config-delete';
    del.textContent = 'Delete space';
    let delArmed = false;
    del.addEventListener('click', () => {
      if (!delArmed) { delArmed = true; del.textContent = 'Confirm delete'; del.classList.add('is-armed'); window.setTimeout(() => { delArmed = false; del.textContent = 'Delete space'; del.classList.remove('is-armed'); }, 3000); return; }
      void (async () => {
        try {
          await host.api.del(`/api/spaces/${s.id}`);
          try { localStorage.removeItem('ca2-space'); } catch { /* ignore */ }
          try { host.shell.setActiveSpace(null); } catch { /* older host */ }
          host.toast(`Space "${s.title}" deleted.`, 'success');
          host.navigate('#/');
        } catch (err) { host.toast(`Delete failed — ${err instanceof Error ? err.message : 'unknown error'}`, 'error'); }
      })();
    });
    foot.appendChild(del);

    popover.append(nameLabel, nameInput, metaLabel, metaRow, insLabel, insHint, insArea, foot);
    document.body.appendChild(popover);
    const onDocDown = (e: PointerEvent): void => {
      if (popover && !popover.contains(e.target as Node) && !(e.target as HTMLElement).closest('.spaces-header-toggle')) {
        closePopover();
        document.removeEventListener('pointerdown', onDocDown);
      }
    };
    document.addEventListener('pointerdown', onDocDown);
  }

  const onHash = (): void => { closePopover(); void load(); };
  const onSpace = (raw: unknown): void => {
    const detail = raw as { id?: string } | undefined;
    if (detail?.id && detail.id !== space?.id) void load();
  };

  return {
    mount(el: HTMLElement): void {
      disposed = false;
      root = el;
      window.addEventListener('hashchange', onHash);
      offSpace = host.events.on(SPACE_CHANGED_EVENT, onSpace);
      void load();
    },
    unmount(): void {
      disposed = true;
      closePopover();
      setBarOpen(false);
      window.removeEventListener('hashchange', onHash);
      offSpace?.(); offSpace = null;
      root = null; space = null;
    },
  };
}

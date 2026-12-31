import type { ModuleHostApi, ModuleStore } from 'ca:host';
import { openNoteWidgetDialog } from './space-dialog.js';
import { resolveSpaceLayout, findFirstFitWidgetPlacement, positionToToken, sizeToToken, normalizeWidgetSize, GRID_COORD_MIN, GRID_COORD_MAX, MAX_WIDGET_COLS, MAX_WIDGET_ROWS } from './layout.js';
import { SPACE_CHANGED_EVENT } from './events.js';

// Spaces (Constellation OS Item 4): layout-independent application
// workspaces. Canvas, Focus, and Tiling render the SAME versioned surface
// instances (schema v2: app / module-widget / space-native-widget). The
// existing camera Canvas and its layout engine are preserved verbatim;
// Focus and Tiling mount the same surfaces without touching their module
// stores or the saved Canvas placements. Hyprland-inspired touches: a
// clear active-pane treatment, managed gaps, predictable keyboard focus
// movement (Alt+arrows), workspace switching (Alt+1..9 / toolbar), and
// restrained transitions with a reduced-motion fallback. Narrow/mobile
// viewports intentionally fall back to Focus/stacked presentation.

interface WidgetDescriptor { id: string; kind: 'yaml' | 'code'; meta: Record<string, unknown> }
type SpaceMode = 'canvas' | 'focus' | 'tiling';
type SurfaceKind = 'app' | 'module-widget' | 'space-native-widget';
interface CanvasPlacement { position?: string; size?: string; minimized?: boolean }
interface Surface {
  instance: string;
  owner: string;
  kind: SurfaceKind;
  widgetId?: string;
  presentation?: { title?: string; minimized?: boolean };
  config?: Record<string, unknown>;
  placement?: { canvas?: CanvasPlacement; focus?: { order?: number }; tiling?: { slot?: number; span?: number } };
}
interface SpaceFull {
  id: string; title: string; icon: string; color: string; instructions: string;
  widgets: WidgetDescriptor[];
  layout: Record<string, CanvasPlacement>;
  version?: number;
  mode?: SpaceMode;
  focused?: string | null;
  surfaces?: Surface[];
}
interface SpaceSummary { id: string; title: string; icon: string; color: string; widgetCount: number; updatedAt: number }
interface ModuleLite {
  id: string; title: string; icon: string; status?: string; hasView?: boolean; instances?: 'multi' | 'singleton';
  shell?: { application?: boolean };
  widgets?: { id: string; title: string; description?: string; icon?: string; multiple?: boolean }[];
}

interface Metrics {
  colWidth: number; rowHeight: number; gap: number;
  colStep: number; rowStep: number; viewportWidth: number; viewportHeight: number;
}
interface Bounds { minCol: number; maxCol: number; minRow: number; maxRow: number }

const MIN_VISIBLE_EDGE = 1; // GRID_CAMERA_MIN_VISIBLE_EDGE_COLS/ROWS in v1
const MOBILE_BREAKPOINT = 720;

interface WidgetDefinitionShape {
  title?: string;
  mount(el: HTMLElement, ctx: { host: ModuleHostApi; spaceId: string; widgetId: string; instanceId?: string }): void | (() => void);
}

function iconEl(name: string): HTMLElement {
  const i = document.createElement('x-icon');
  i.textContent = name;
  return i;
}
function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'widget';
}
function clamp(v: number, lo: number, hi: number): number { return Math.min(hi, Math.max(lo, v)); }
function prefersReducedMotion(): boolean {
  try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
}
function isNarrow(): boolean {
  try { return window.innerWidth <= MOBILE_BREAKPOINT || window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT}px)`).matches; } catch { return window.innerWidth <= MOBILE_BREAKPOINT; }
}

export function createStore(host: ModuleHostApi): ModuleStore {
  let root: HTMLElement | null = null;
  let canvas: HTMLElement | null = null;
  let focusLayer: HTMLElement | null = null;
  let tilingLayer: HTMLElement | null = null;
  let overviewLayer: HTMLElement | null = null;
  let workspaceSwitch: HTMLElement | null = null;
  let modeSwitch: HTMLElement | null = null;
  let current: SpaceFull | null = null;
  let spacesList: SpaceSummary[] = [];
  let modulesCache: ModuleLite[] | null = null;
  let disposers = new Map<string, (() => void)[]>();
  let cardEls = new Map<string, HTMLElement>();
  let camera = { x: 0, y: 0 };
  let layout: ReturnType<typeof resolveSpaceLayout> | null = null;
  let sizeTokens: Record<string, string> = {};
  let disposed = false;
  let offSpaceChanged: (() => void) | null = null;
  let picker: HTMLElement | null = null;
  let overviewOpen = false;
  let keyHandler: ((e: KeyboardEvent) => void) | null = null;
  let live = false;
  let ctxSeq = 0;
  let offRefresh: (() => void) | null = null;

  /* ---------------- surfaces & placement ---------------- */

  function surfacesOf(space: SpaceFull): Surface[] {
    if (Array.isArray(space.surfaces) && space.surfaces.length) return space.surfaces;
    // Fallback for an older window/backend response: derive native surfaces.
    return space.widgets.map((w) => {
      const surface: Surface = { instance: w.id, owner: 'space', kind: 'space-native-widget' };
      const c = space.layout[w.id];
      if (c) surface.placement = { canvas: { ...c } };
      return surface;
    });
  }

  function nativeDescriptor(id: string): WidgetDescriptor | undefined {
    return current?.widgets.find((w) => w.id === id);
  }

  function surfaceTitle(s: Surface): string {
    if (s.presentation?.title) return s.presentation.title;
    if (s.kind === 'space-native-widget') {
      const d = nativeDescriptor(s.instance);
      if (d && typeof d.meta.name === 'string' && d.meta.name) return d.meta.name;
      if (d && typeof d.meta.title === 'string' && d.meta.title) return d.meta.title;
      return s.instance;
    }
    const mod = modulesCache?.find((m) => m.id === s.owner);
    if (s.kind === 'module-widget') {
      const decl = mod?.widgets?.find((w) => w.id === s.widgetId);
      return decl?.title || s.widgetId || s.instance;
    }
    return mod?.title || s.owner;
  }

  function surfaceIsMinimized(s: Surface): boolean {
    return Boolean(s.presentation?.minimized || s.placement?.canvas?.minimized);
  }

  function orderedSurfaces(space: SpaceFull, mode: SpaceMode | 'stacked'): Surface[] {
    const list = surfacesOf(space);
    if (mode === 'focus' || mode === 'stacked') {
      const ordered = [...list].sort((a, b) => {
        const ao = a.placement?.focus?.order;
        const bo = b.placement?.focus?.order;
        if (ao !== undefined || bo !== undefined) return (ao ?? Number.MAX_SAFE_INTEGER) - (bo ?? Number.MAX_SAFE_INTEGER);
        return list.indexOf(a) - list.indexOf(b);
      });
      if (mode === 'stacked') {
        const focused = space.focused;
        if (focused) ordered.sort((a, b) => (a.instance === focused ? -1 : b.instance === focused ? 1 : 0));
      }
      return ordered;
    }
    if (mode === 'tiling') {
      return [...list].sort((a, b) => {
        const ao = a.placement?.tiling?.slot;
        const bo = b.placement?.tiling?.slot;
        if (ao !== undefined || bo !== undefined) return (ao ?? Number.MAX_SAFE_INTEGER) - (bo ?? Number.MAX_SAFE_INTEGER);
        return list.indexOf(a) - list.indexOf(b);
      });
    }
    return list;
  }

  function effectiveMode(): SpaceMode | 'stacked' {
    if (!current) return 'canvas';
    if (isNarrow()) return 'stacked';
    return current.mode ?? 'canvas';
  }

  async function publishContext(): Promise<void> {
    const seq = ++ctxSeq;
    const count = current ? surfacesOf(current).length : 0;
    const summary = overviewOpen
      ? `Spaces — overview with ${spacesList.length} Space${spacesList.length === 1 ? '' : 's'}.`
      : current
        ? `Spaces — ${current.title}: ${count} surface${count === 1 ? '' : 's'}, ${current.mode ?? 'canvas'} mode.`
        : 'Spaces — no Space is open.';
    const ok = await host.shell.publishContext('spaces', {
      summary,
      actions: ['open', 'overview', 'refresh'],
    });
    if (seq !== ctxSeq) return;
    if (!live && ok) host.shell.clearContext('spaces');
  }

  function updateShellContext(surface?: string | null): void {
    if (!current) {
      try { host.shell.setActiveSpace(null); } catch { /* older host */ }
      void publishContext();
      return;
    }
    try {
      host.shell.setActiveSpace({
        id: current.id,
        mode: current.mode ?? 'canvas',
        focused: current.focused ?? null,
        surface: surface !== undefined ? surface : null,
      });
    } catch { /* older host */ }
    try { localStorage.setItem('ca2-space', current.id); } catch { /* private mode */ }
    void publishContext();
  }

  function updateHash(): void {
    if (overviewOpen) {
      const want = '#/m/_core/spaces?overview=1';
      if (location.hash !== want) history.replaceState(null, '', want);
      return;
    }
    if (!current) {
      if (location.hash.startsWith('#/m/_core/spaces?')) history.replaceState(null, '', '#/m/_core/spaces');
      return;
    }
    const params = new URLSearchParams();
    params.set('space', current.id);
    if (current.focused) params.set('surface', current.focused);
    if ((current.mode ?? 'canvas') !== 'canvas') params.set('mode', current.mode ?? 'canvas');
    const want = `#/m/_core/spaces?${params.toString()}`;
    if (location.hash !== want) history.replaceState(null, '', want);
  }

  function routeSpaceId(): string | null {
    const m = /[?&]space=([a-z0-9][a-z0-9-_]*)/.exec(location.hash);
    if (m) return m[1];
    if (location.hash.startsWith('#/m/_core/spaces')) {
      try { return localStorage.getItem('ca2-space'); } catch { return null; }
    }
    return null;
  }
  function routeParam(name: string): string | null {
    const m = new RegExp(`[?&]${name}=([a-z0-9][a-z0-9-_]*)`).exec(location.hash);
    return m ? m[1] : null;
  }

  /* ---------------- camera canvas metrics ---------------- */

  function metrics(): Metrics {
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const rowHeight = 4.6 * rem;
    const gap = 1 * rem;
    return {
      colWidth: rowHeight, rowHeight, gap,
      colStep: rowHeight + gap, rowStep: rowHeight + gap,
      viewportWidth: Math.max(1, canvas?.clientWidth ?? 1),
      viewportHeight: Math.max(1, canvas?.clientHeight ?? 1),
    };
  }

  function layoutInputs(space: SpaceFull) {
    const surfaces = surfacesOf(space);
    const widgetPositions: Record<string, unknown> = {};
    const widgetSizes: Record<string, unknown> = {};
    const minimizedWidgetIds: string[] = [];
    for (const s of surfaces) {
      const canvasPlacement = s.placement?.canvas ?? {};
      widgetPositions[s.instance] = canvasPlacement.position;
      widgetSizes[s.instance] = canvasPlacement.size;
      if (surfaceIsMinimized(s)) minimizedWidgetIds.push(s.instance);
    }
    return { surfaceIds: surfaces.map((s) => s.instance), widgetPositions, widgetSizes, minimizedWidgetIds };
  }

  function resolveCurrent(space: SpaceFull) {
    const input = layoutInputs(space);
    sizeTokens = {};
    for (const s of surfacesOf(space)) {
      sizeTokens[s.instance] = sizeToToken(normalizeWidgetSize(s.placement?.canvas?.size));
    }
    return resolveSpaceLayout({
      widgetIds: input.surfaceIds, widgetPositions: input.widgetPositions,
      widgetSizes: input.widgetSizes, minimizedWidgetIds: input.minimizedWidgetIds,
    });
  }

  function contentBounds(): Bounds | null {
    if (!layout || !current) return null;
    const surfaces = surfacesOf(current);
    if (!surfaces.length) return null;
    const b: Bounds = { minCol: Infinity, maxCol: -Infinity, minRow: Infinity, maxRow: -Infinity };
    for (const s of surfaces) {
      const p = layout.positions[s.instance]; const sz = layout.renderedSizes[s.instance];
      if (!p || !sz) continue;
      b.minCol = Math.min(b.minCol, p.col); b.maxCol = Math.max(b.maxCol, p.col + sz.cols);
      b.minRow = Math.min(b.minRow, p.row); b.maxRow = Math.max(b.maxRow, p.row + sz.rows);
    }
    return Number.isFinite(b.minCol) ? b : null;
  }

  function cameraRange(m: Metrics) {
    const bounds = contentBounds();
    if (!bounds) return null;
    const contentWidth = Math.max(0, bounds.maxCol - bounds.minCol);
    const contentHeight = Math.max(0, bounds.maxRow - bounds.minRow);
    const visibleEdgeCols = Math.min(MIN_VISIBLE_EDGE, contentWidth);
    const visibleEdgeRows = Math.min(MIN_VISIBLE_EDGE, contentHeight);
    const visibleHalfCols = m.viewportWidth / (2 * Math.max(m.colStep, 1));
    const visibleHalfRows = m.viewportHeight / (2 * Math.max(m.rowStep, 1));
    return {
      minCenterCol: (bounds.minCol + visibleEdgeCols) - visibleHalfCols,
      maxCenterCol: (bounds.maxCol - visibleEdgeCols) + visibleHalfCols,
      minCenterRow: (bounds.minRow + visibleEdgeRows) - visibleHalfRows,
      maxCenterRow: (bounds.maxRow - visibleEdgeRows) + visibleHalfRows,
      visibleHalfCols, visibleHalfRows,
    };
  }

  function clampCamera(m: Metrics): void {
    const range = cameraRange(m);
    if (!range) { camera = { x: 0, y: 0 }; return; }
    const centerCol = clamp(-camera.x / Math.max(m.colStep, 1), range.minCenterCol, range.maxCenterCol);
    const centerRow = clamp(-camera.y / Math.max(m.rowStep, 1), range.minCenterRow, range.maxCenterRow);
    camera = { x: -centerCol * m.colStep, y: -centerRow * m.rowStep };
  }

  function initialCamera(m: Metrics): void {
    const bounds = contentBounds();
    const range = cameraRange(m);
    if (!bounds || !range) { camera = { x: 0, y: 0 }; return; }
    const centerCol = clamp((bounds.minCol + bounds.maxCol) / 2, range.minCenterCol, range.maxCenterCol);
    const canvasTop = canvas ? canvas.getBoundingClientRect().top : 0;
    const barBottom = host.shell.chrome().top;
    const insetPx = Math.max(0, barBottom - canvasTop) + 0.5 * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16);
    const insetRows = insetPx / Math.max(m.rowStep, 1);
    const centerRow = clamp((bounds.minRow + range.visibleHalfRows) - insetRows, range.minCenterRow, range.maxCenterRow);
    camera = { x: -centerCol * m.colStep, y: -centerRow * m.rowStep };
  }

  function frameFor(wid: string, m: Metrics): { left: number; top: number; width: number; height: number } | null {
    if (!layout) return null;
    const p = layout.positions[wid]; const s = layout.renderedSizes[wid];
    if (!p || !s) return null;
    const originX = (m.viewportWidth / 2) + camera.x;
    const originY = (m.viewportHeight / 2) + camera.y;
    return {
      left: originX + (p.col * m.colStep),
      top: originY + (p.row * m.rowStep),
      width: (s.cols * m.colWidth) + (Math.max(0, s.cols - 1) * m.gap),
      height: (s.rows * m.rowHeight) + (Math.max(0, s.rows - 1) * m.gap),
    };
  }

  function applyFrames(except?: string): void {
    const m = metrics();
    for (const [wid, el] of cardEls) {
      if (wid === except) continue;
      const f = frameFor(wid, m);
      if (!f) continue;
      el.style.left = `${f.left}px`; el.style.top = `${f.top}px`;
      el.style.width = `${f.width}px`; el.style.height = `${f.height}px`;
    }
    if (canvas) {
      const originX = (m.viewportWidth / 2) + camera.x;
      const originY = (m.viewportHeight / 2) + camera.y;
      canvas.style.setProperty('--spaces-grid-overlay-col-step', `${m.colStep}px`);
      canvas.style.setProperty('--spaces-grid-overlay-row-step', `${m.rowStep}px`);
      canvas.style.setProperty('--spaces-grid-overlay-offset-x', `${((originX % m.colStep) + m.colStep) % m.colStep}px`);
      canvas.style.setProperty('--spaces-grid-overlay-offset-y', `${((originY % m.rowStep) + m.rowStep) % m.rowStep}px`);
    }
  }

  /* ---------------- surface lifecycle ---------------- */

  function retireWidgetPanels(): void {
    if (!root || !root.isConnected) return;
    // Retires panel stores whose slots left the DOM; never mounts new slots.
    void host.composeTiles(root).catch(() => { /* failure isolated */ });
  }

  function disposeSurface(instance: string): void {
    for (const d of disposers.get(instance) ?? []) { try { d(); } catch { /* a widget's cleanup never breaks the canvas */ } }
    disposers.delete(instance);
    retireWidgetPanels();
  }

  function addDisposer(instance: string, fn: () => void): void {
    disposers.set(instance, [...(disposers.get(instance) ?? []), fn]);
  }

  function markSurfaceFailure(target: HTMLElement, title: string, message: string): void {
    target.classList.add('spaces-surface-failed');
    target.replaceChildren();
    const box = document.createElement('div');
    box.className = 'spaces-widget-placeholder spaces-surface-error';
    const strong = document.createElement('strong');
    strong.textContent = `Widget failed: ${title}`;
    const detail = document.createElement('span');
    detail.textContent = message.slice(0, 180);
    box.append(strong, detail);
    target.appendChild(box);
  }

  async function mountSurfaceBody(s: Surface, target: HTMLElement, titleEl: HTMLElement): Promise<void> {
    if (!current) return;
    const space = current;
    disposeSurface(s.instance);
    target.replaceChildren();
    if (s.kind === 'space-native-widget') {
      const d = nativeDescriptor(s.instance);
      if (!d) { markSurfaceFailure(target, surfaceTitle(s), 'widget record not found'); return; }
      if (d.kind === 'code') {
        const loading = document.createElement('div');
        loading.className = 'spaces-widget-placeholder';
        loading.textContent = 'Loading widget...';
        target.appendChild(loading);
        try {
          const mod = await import(`/api/spaces/${space.id}/widgets/${s.instance}/compiled`) as { default?: WidgetDefinitionShape };
          const def = mod.default;
          if (!def || typeof def.mount !== 'function') throw new Error('widget has no defineWidget default export');
          if (disposed || current !== space) return;
          target.replaceChildren();
          const cleanup = def.mount(target, { host, spaceId: space.id, widgetId: s.instance, instanceId: s.instance });
          if (typeof cleanup === 'function') addDisposer(s.instance, cleanup);
          if (def.title) titleEl.textContent = def.title;
        } catch (err) {
          if (disposed) return;
          markSurfaceFailure(target, surfaceTitle(s), err instanceof Error ? err.message.split('\n')[0] : 'unknown error');
          target.closest('.spaces-widget-card, .spaces-pane')?.classList.add('is-error');
        }
        return;
      }
      // YAML widgets: markdown body + optional link (v1's YAML type system).
      const bodyText = typeof d.meta.body === 'string' ? d.meta.body : '';
      if (bodyText) target.appendChild(host.markdown.render(bodyText, 'widget'));
      if (typeof d.meta.link === 'string' && d.meta.link) {
        const a = document.createElement('a');
        a.href = d.meta.link; a.target = '_blank'; a.rel = 'noreferrer';
        a.className = 'spaces-widget-link';
        a.textContent = bodyText ? 'Open link' : d.meta.link;
        target.appendChild(a);
      }
      if (!bodyText && !d.meta.link) {
        const p = document.createElement('div');
        p.className = 'spaces-widget-placeholder';
        p.textContent = 'Empty widget.';
        target.appendChild(p);
      }
      return;
    }
    if (s.kind === 'module-widget') {
      const slot = document.createElement('div');
      slot.className = 'spaces-module-widget-slot';
      slot.setAttribute('data-tile', `${s.owner}:${s.widgetId}`);
      slot.setAttribute('data-widget-title', surfaceTitle(s));
      slot.setAttribute('data-widget-instance', s.instance);
      slot.setAttribute('data-widget-surface', 'space-widget');
      slot.setAttribute('data-widget-app', s.owner);
      slot.setAttribute('data-widget-config', JSON.stringify(s.config ?? {}));
      target.appendChild(slot);
      addDisposer(s.instance, () => { slot.remove(); });
      await host.composeTiles(target);
      return;
    }
    // Full app surface: same owner brokered API/URLs/CSS, fresh store and
    // per-instance SurfaceContext via the validated host seam.
    const loading = document.createElement('div');
    loading.className = 'spaces-widget-placeholder';
    loading.textContent = 'Opening app...';
    target.appendChild(loading);
    try {
      const request: { spaceId: string; instanceId: string; owner: string; kind: 'app'; config?: Record<string, unknown>; title?: string } = {
        spaceId: space.id, instanceId: s.instance, owner: s.owner, kind: 'app',
      };
      if (s.config) request.config = s.config;
      request.title = surfaceTitle(s);
      const mounted = await host.shell.mountSurface(target, request);
      if (disposed || current !== space) { mounted.unmount(); return; }
      if (!mounted.mounted) {
        markSurfaceFailure(target, surfaceTitle(s), mounted.error ?? 'app surface failed to mount');
        target.closest('.spaces-widget-card, .spaces-pane')?.classList.add('is-error');
        return;
      }
      addDisposer(s.instance, mounted.unmount);
    } catch (err) {
      if (disposed) return;
      markSurfaceFailure(target, surfaceTitle(s), err instanceof Error ? err.message.split('\n')[0] : 'app surface failed');
      target.closest('.spaces-widget-card, .spaces-pane')?.classList.add('is-error');
    }
  }

  /* ---------------- persistence ---------------- */

  async function persistLayout(out: ReturnType<typeof resolveSpaceLayout>, tokens: Record<string, string>): Promise<void> {
    if (!current) return;
    const space = current;
    const record: Record<string, { position: string; size: string; minimized?: boolean }> = {};
    for (const s of surfacesOf(space)) {
      const p = out.positions[s.instance];
      if (!p) continue;
      record[s.instance] = { position: positionToToken(p), size: tokens[s.instance] ?? sizeTokens[s.instance], ...(out.minimizedMap[s.instance] ? { minimized: true } : {}) };
    }
    const rects = new Map<string, DOMRect>();
    for (const [wid, el] of cardEls) rects.set(wid, el.getBoundingClientRect());
    const res = await host.api.post(`/api/spaces/${space.id}/layout`, { layout: record }) as { space: SpaceFull };
    current = res.space;
    layout = resolveCurrent(current);
    renderMode(rects);
  }

  function resolvedWith(patch: Parameters<typeof resolveSpaceLayout>[0]): ReturnType<typeof resolveSpaceLayout> {
    if (!current) throw new Error('no space');
    const input = layoutInputs(current);
    return resolveSpaceLayout({
      widgetIds: input.surfaceIds, widgetPositions: input.widgetPositions,
      widgetSizes: input.widgetSizes, minimizedWidgetIds: input.minimizedWidgetIds, ...patch,
    });
  }

  /* ---------------- small surface actions ---------------- */

  async function focusSurface(instance: string): Promise<void> {
    if (!current || current.focused === instance) { renderMode(); return; }
    try {
      const res = await host.api.post(`/api/spaces/${current.id}/focus`, { instance }) as { space: SpaceFull };
      current = res.space;
      updateHash();
      updateShellContext(current.focused ?? null);
      renderMode();
    } catch (err) {
      host.toast(`Focus failed — ${err instanceof Error ? err.message : 'unknown error'}`, 'error');
    }
  }

  async function setMode(mode: SpaceMode, focused?: string): Promise<void> {
    if (!current) return;
    try {
      const body: { mode: SpaceMode; focused?: string } = { mode };
      if (focused) body.focused = focused;
      const res = await host.api.post(`/api/spaces/${current.id}/mode`, body) as { space: SpaceFull };
      current = res.space;
      updateHash();
      updateShellContext(current.focused ?? null);
      renderMode();
    } catch (err) {
      host.toast(`Mode change failed — ${err instanceof Error ? err.message : 'unknown error'}`, 'error');
    }
  }

  async function setSurfaceMinimized(s: Surface, minimized: boolean): Promise<void> {
    if (!current) return;
    try {
      const res = await host.api.post(`/api/spaces/${current.id}/surfaces/${s.instance}/presentation`, { minimized }) as { space: SpaceFull };
      current = res.space;
      renderMode();
    } catch (err) {
      host.toast(`Minimize failed — ${err instanceof Error ? err.message : 'unknown error'}`, 'error');
    }
  }

  async function removeSurface(s: Surface): Promise<void> {
    if (!current) return;
    const title = surfaceTitle(s);
    try {
      await host.api.del(`/api/spaces/${current.id}/surfaces/${s.instance}`);
      disposeSurface(s.instance);
      const fresh = (await host.api.get(`/api/spaces/${current.id}`) as { space: SpaceFull }).space;
      current = fresh;
      layout = resolveCurrent(fresh);
      updateHash();
      updateShellContext(current.focused ?? null);
      renderMode();
      host.toast(`Removed "${title}".`, 'success');
    } catch (err) {
      host.toast(`Remove failed — ${err instanceof Error ? err.message : 'unknown error'}`, 'error');
    }
  }

  function openFullApp(s: Surface): void {
    if (s.kind === 'space-native-widget') return;
    void host.shell.openApp(s.owner).then((ok) => {
      if (!ok) host.navigate(`#/m/${encodeURIComponent(s.owner.split('/')[0] ?? '')}/${encodeURIComponent(s.owner.split('/')[1] ?? '')}`);
    }).catch(() => host.navigate('#/m/_core/spaces'));
  }

  async function openSurfaceBeside(s: Surface): Promise<void> {
    if (!current) return;
    const existingSlots = surfacesOf(current).map((x) => x.placement?.tiling?.slot ?? 0);
    const nextSlot = existingSlots.length ? Math.max(...existingSlots) + 1 : 0;
    try {
      await host.api.post(`/api/spaces/${current.id}/surfaces`, {
        surface: {
          instance: s.instance, owner: s.owner, kind: s.kind,
          ...(s.widgetId ? { widgetId: s.widgetId } : {}),
          ...(s.config ? { config: s.config } : {}),
          ...(s.presentation ? { presentation: s.presentation } : {}),
          placement: { ...(s.placement ?? {}), tiling: { slot: nextSlot } },
        },
      });
      const res = await host.api.post(`/api/spaces/${current.id}/mode`, { mode: 'tiling', focused: s.instance }) as { space: SpaceFull };
      current = res.space;
      layout = resolveCurrent(current);
      updateHash();
      updateShellContext(current.focused ?? null);
      renderMode();
    } catch (err) {
      host.toast(`Open beside failed — ${err instanceof Error ? err.message : 'unknown error'}`, 'error');
    }
  }

  async function openInNewSpace(owner: string, kind: SurfaceKind, widgetId?: string, title?: string): Promise<void> {
    try {
      const base = slug(title || widgetId || owner.split('/').pop() || 'space');
      const existing = (await host.api.get('/api/spaces') as { spaces: SpaceSummary[] }).spaces.map((s) => s.id);
      let id = base;
      for (let n = 2; existing.includes(id); n += 1) id = `${base}-${n}`;
      await host.api.post('/api/spaces', { id, title: title || widgetId || owner.split('/').pop() || id });
      const surface: Record<string, unknown> = { instance: widgetId || owner.split('/').pop() || 'surface', owner, kind };
      if (kind === 'module-widget' && widgetId) surface.widgetId = widgetId;
      await host.api.post(`/api/spaces/${id}/surfaces`, { surface });
      await host.api.post(`/api/spaces/${id}/mode`, { mode: 'focus', focused: surface.instance });
      const target = `#/m/_core/spaces?space=${id}&surface=${encodeURIComponent(String(surface.instance))}&mode=focus`;
      if (location.hash === target) { await openSpace(id); } else { location.hash = target; }
    } catch (err) {
      host.toast(`New Space failed — ${err instanceof Error ? err.message : 'unknown error'}`, 'error');
    }
  }

  /* ---------------- cards (Canvas) ---------------- */

  function paneActions(s: Surface, light: boolean): HTMLElement {
    const actions = document.createElement('div');
    actions.className = 'spaces-pane-actions';
    const mk = (icon: string, title: string, run: () => void): HTMLButtonElement => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'spaces-widget-control-button'; b.title = title;
      b.appendChild(iconEl(icon));
      b.addEventListener('click', (e) => { e.stopPropagation(); run(); });
      actions.appendChild(b);
      return b;
    };
    mk('center_focus_strong', 'Focus this surface', () => { void focusSurface(s.instance); });
    if (s.kind !== 'space-native-widget') mk('open_in_new', 'Open full app', () => openFullApp(s));
    if (!light) {
      mk('splitscreen', 'Open beside', () => { void openSurfaceBeside(s); });
      mk('launch', 'Open in a new Space', () => {
        if (s.kind === 'space-native-widget') {
          void openInNewSpace('space', s.kind, s.instance, surfaceTitle(s));
        } else {
          void openInNewSpace(s.owner, s.kind, s.widgetId, surfaceTitle(s));
        }
      });
    }
    return actions;
  }

  function buildCanvasCard(s: Surface): HTMLElement {
    const minimized = Boolean(layout?.minimizedMap[s.instance]);
    const focused = current?.focused === s.instance;
    const card = document.createElement('article');
    card.className = `spaces-widget-card${minimized ? ' is-minimized' : ''}${focused ? ' is-active' : ''}`;
    card.dataset.widgetId = s.instance;
    card.dataset.surfaceKind = s.kind;

    const controls = document.createElement('div');
    controls.className = 'spaces-widget-card-controls';
    const reloadBtn = document.createElement('button');
    reloadBtn.type = 'button'; reloadBtn.className = 'spaces-widget-control-button'; reloadBtn.title = 'Reload widget';
    reloadBtn.appendChild(iconEl('refresh'));
    const titleEl = document.createElement('span');
    titleEl.className = 'spaces-widget-card-title';
    titleEl.textContent = surfaceTitle(s);
    const spacer = document.createElement('span');
    spacer.className = 'spaces-widget-controls-spacer';
    const minBtn = document.createElement('button');
    minBtn.type = 'button'; minBtn.className = 'spaces-widget-control-button';
    minBtn.title = minimized ? 'Restore widget' : 'Minimize widget';
    minBtn.appendChild(iconEl(minimized ? 'add' : 'remove'));
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button'; closeBtn.className = 'spaces-widget-control-button'; closeBtn.title = 'Remove widget';
    closeBtn.appendChild(iconEl('close'));
    controls.append(reloadBtn, titleEl, paneActions(s, true), spacer, minBtn, closeBtn);

    const body = document.createElement('div');
    body.className = 'spaces-widget-card-body';
    const target = document.createElement('div');
    target.className = 'spaces-widget-render-target';
    body.appendChild(target);

    const handle = document.createElement('button');
    handle.type = 'button';
    handle.className = 'spaces-widget-resize-handle';
    handle.title = 'Resize widget — Left/Right change width, Up/Down change height';
    handle.setAttribute('aria-label', `Resize ${surfaceTitle(s)}: Left and Right change width, Up and Down change height`);
    handle.setAttribute('aria-keyshortcuts', 'ArrowLeft ArrowRight ArrowUp ArrowDown');

    card.tabIndex = 0;
    card.setAttribute('role', 'group');
    card.setAttribute('aria-roledescription', 'Space canvas widget');
    card.setAttribute('aria-label', `${surfaceTitle(s)} widget. Ctrl+Arrow keys move it on the canvas.`);
    card.setAttribute('aria-keyshortcuts', 'Control+ArrowLeft Control+ArrowRight Control+ArrowUp Control+ArrowDown');
    card.title = 'Move with Ctrl+Arrow keys (Meta+Arrow on macOS)';

    card.append(controls, body, handle);
    void mountSurfaceBody(s, target, titleEl);

    reloadBtn.addEventListener('click', (e) => { e.stopPropagation(); void mountSurfaceBody(s, target, titleEl); });
    minBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const out = resolvedWith({ anchorWidgetId: s.instance, anchorMinimized: !minimized });
      void persistLayout(out, { ...sizeTokens });
    });
    closeBtn.addEventListener('click', (e) => { e.stopPropagation(); void removeSurface(s); });
    card.addEventListener('dblclick', (e) => {
      if ((e.target as HTMLElement).closest('button')) return;
      void focusSurface(s.instance);
    });

    controls.addEventListener('pointerdown', (down) => {
      if (down.button !== 0) return;
      if ((down.target as HTMLElement).closest('button')) return;
      down.preventDefault();
      beginMove(s.instance, card, down);
    });
    handle.addEventListener('pointerdown', (down) => {
      if (down.button !== 0) return;
      down.preventDefault();
      down.stopPropagation();
      beginResize(s.instance, card, down);
    });
    // Keyboard equivalents (Constellation OS polish): the card itself moves
    // with Ctrl+Arrow (Meta+Arrow on macOS), the focusable resize control
    // resizes one cell per arrow key. Both reuse the same gated layout write
    // as the pointer paths and never mutate the layout model directly.
    card.addEventListener('keydown', (e) => {
      if (e.target !== card) return;
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      const delta = keyDelta(e.key);
      if (!delta) return;
      e.preventDefault();
      e.stopPropagation();
      keyboardMove(s.instance, delta.cols, delta.rows);
    });
    handle.addEventListener('keydown', (e) => {
      if (e.target !== handle) return;
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const delta = keyDelta(e.key);
      if (!delta) return;
      e.preventDefault();
      e.stopPropagation();
      keyboardResize(s.instance, delta.cols, delta.rows);
    });
    return card;
  }

  /* ---------------- keyboard move / resize (Canvas only) ---------------- */

  function keyDelta(key: string): { cols: number; rows: number } | null {
    if (key === 'ArrowLeft') return { cols: -1, rows: 0 };
    if (key === 'ArrowRight') return { cols: 1, rows: 0 };
    if (key === 'ArrowUp') return { cols: 0, rows: -1 };
    if (key === 'ArrowDown') return { cols: 0, rows: 1 };
    return null;
  }

  function canvasKeyboardTarget(wid: string): { pos: { col: number; row: number }; size: { cols: number; rows: number } } | null {
    if (!current || !layout || !canvas || canvas.hidden) return null;
    if (effectiveMode() !== 'canvas') return null;
    const pos = layout.positions[wid];
    const size = layout.renderedSizes[wid];
    if (!pos || !size) return null;
    return { pos, size };
  }

  // Bounded, collision-free placement check using the same rect rules as the
  // layout engine (clamped grid coordinates, rendered sizes, no overlap).
  function placementCellFree(wid: string, pos: { col: number; row: number }, size: { cols: number; rows: number }): boolean {
    if (!current || !layout) return false;
    if (pos.col < GRID_COORD_MIN || pos.row < GRID_COORD_MIN) return false;
    if (pos.col + size.cols - 1 > GRID_COORD_MAX || pos.row + size.rows - 1 > GRID_COORD_MAX) return false;
    const right = pos.col + size.cols - 1;
    const bottom = pos.row + size.rows - 1;
    for (const s of surfacesOf(current)) {
      if (s.instance === wid) continue;
      const op = layout.positions[s.instance];
      const os = layout.renderedSizes[s.instance];
      if (!op || !os) continue;
      const oRight = op.col + os.cols - 1;
      const oBottom = op.row + os.rows - 1;
      if (!(right < op.col || pos.col > oRight || bottom < op.row || pos.row > oBottom)) return false;
    }
    return true;
  }

  function keyboardMove(wid: string, dCol: number, dRow: number): boolean {
    const target = canvasKeyboardTarget(wid);
    if (!target) return false;
    const candidate = {
      col: clamp(target.pos.col + dCol, GRID_COORD_MIN, GRID_COORD_MAX),
      row: clamp(target.pos.row + dRow, GRID_COORD_MIN, GRID_COORD_MAX),
    };
    if (candidate.col === target.pos.col && candidate.row === target.pos.row) return false;
    if (!placementCellFree(wid, candidate, target.size)) return false;
    const out = resolvedWith({ anchorWidgetId: wid, anchorPosition: candidate });
    if (out.positions[wid]?.col !== candidate.col || out.positions[wid]?.row !== candidate.row) return false;
    void persistLayout(out, { ...sizeTokens });
    return true;
  }

  function keyboardResize(wid: string, dCols: number, dRows: number): boolean {
    const target = canvasKeyboardTarget(wid);
    if (!target) return false;
    if (layout?.minimizedMap[wid]) return false;
    const currentSize = normalizeWidgetSize(target.size);
    const next = normalizeWidgetSize({
      cols: clamp(currentSize.cols + dCols, 1, MAX_WIDGET_COLS),
      rows: clamp(currentSize.rows + dRows, 1, MAX_WIDGET_ROWS),
    });
    if (next.cols === currentSize.cols && next.rows === currentSize.rows) return false;
    if (!placementCellFree(wid, target.pos, next)) return false;
    const tokens = { ...sizeTokens, [wid]: sizeToToken(next) };
    const out = resolvedWith({ anchorWidgetId: wid, anchorPosition: target.pos, anchorSize: next });
    void persistLayout(out, tokens);
    return true;
  }

  function beginMove(wid: string, card: HTMLElement, down: PointerEvent): void {
    if (!current || !layout || !canvas) return;
    const m = metrics();
    const startFrame = frameFor(wid, m);
    if (!startFrame) return;
    const startX = down.clientX, startY = down.clientY;
    const camStart = { ...camera };
    card.classList.add('is-layout-active');
    canvas.classList.add('is-layout-active');
    const onMove = (e: PointerEvent): void => {
      const rect = (canvas as HTMLElement).getBoundingClientRect();
      let nudged = false;
      if (e.clientX - rect.left < 28) { camera.x += 8; nudged = true; }
      if (rect.right - e.clientX < 28) { camera.x -= 8; nudged = true; }
      if (e.clientY - rect.top < 28) { camera.y += 8; nudged = true; }
      if (rect.bottom - e.clientY < 28) { camera.y -= 8; nudged = true; }
      if (nudged) { clampCamera(metrics()); applyFrames(wid); }
      card.style.left = `${startFrame.left + (e.clientX - startX) + (camera.x - camStart.x)}px`;
      card.style.top = `${startFrame.top + (e.clientY - startY) + (camera.y - camStart.y)}px`;
    };
    const onUp = (e: PointerEvent): void => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      card.classList.remove('is-layout-active');
      canvas?.classList.remove('is-layout-active');
      const mm = metrics();
      const left = startFrame.left + (e.clientX - startX) + (camera.x - camStart.x);
      const top = startFrame.top + (e.clientY - startY) + (camera.y - camStart.y);
      const originX = (mm.viewportWidth / 2) + camera.x;
      const originY = (mm.viewportHeight / 2) + camera.y;
      const target = { col: Math.round((left - originX) / mm.colStep), row: Math.round((top - originY) / mm.rowStep) };
      const pos = layout?.positions[wid];
      if (pos && target.col === pos.col && target.row === pos.row) { applyFrames(); return; }
      const out = resolvedWith({ anchorWidgetId: wid, anchorPosition: target });
      void persistLayout(out, { ...sizeTokens });
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  function beginResize(wid: string, card: HTMLElement, down: PointerEvent): void {
    if (!current || !layout || !canvas) return;
    const m = metrics();
    const startFrame = frameFor(wid, m);
    if (!startFrame) return;
    const startX = down.clientX, startY = down.clientY;
    card.classList.add('is-layout-active');
    canvas.classList.add('is-layout-active');
    let lastCols = layout.renderedSizes[wid]?.cols ?? 1;
    let lastRows = layout.renderedSizes[wid]?.rows ?? 1;
    const onMove = (e: PointerEvent): void => {
      const w = clamp(startFrame.width + (e.clientX - startX), m.colWidth, (24 * m.colWidth) + (23 * m.gap));
      const h = clamp(startFrame.height + (e.clientY - startY), m.rowHeight, (24 * m.rowHeight) + (23 * m.gap));
      card.style.width = `${w}px`; card.style.height = `${h}px`;
      lastCols = clamp(Math.round((w + m.gap) / m.colStep), 1, 24);
      lastRows = clamp(Math.round((h + m.gap) / m.rowStep), 1, 24);
    };
    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      card.classList.remove('is-layout-active');
      canvas?.classList.remove('is-layout-active');
      const size = normalizeWidgetSize({ cols: lastCols, rows: lastRows });
      const tokens = { ...sizeTokens, [wid]: sizeToToken(size) };
      const out = resolvedWith({ anchorWidgetId: wid, anchorSize: size });
      void persistLayout(out, tokens);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  /* ---------------- Focus / Tiling / stacked panes ---------------- */

  function buildPane(s: Surface, mode: 'focus' | 'tiling' | 'stacked'): HTMLElement {
    const focused = current?.focused === s.instance;
    const pane = document.createElement('article');
    pane.className = `spaces-pane${focused ? ' is-active' : ''}`;
    pane.dataset.widgetId = s.instance;
    pane.dataset.surfaceKind = s.kind;
    const span = s.placement?.tiling?.span;
    if (mode === 'tiling' && span) pane.dataset.tilingSpan = String(span);

    const head = document.createElement('header');
    head.className = 'spaces-pane-head';
    const titleEl = document.createElement('span');
    titleEl.className = 'spaces-pane-title';
    titleEl.textContent = surfaceTitle(s);
    const kind = document.createElement('span');
    kind.className = 'spaces-pane-kind';
    kind.textContent = s.kind === 'space-native-widget' ? 'widget' : s.kind === 'module-widget' ? 'module widget' : 'app';
    head.append(titleEl, kind, paneActions(s, false));

    const body = document.createElement('div');
    body.className = 'spaces-pane-body';
    const target = document.createElement('div');
    target.className = 'spaces-pane-render-target';
    body.appendChild(target);
    pane.append(head, body);
    void mountSurfaceBody(s, target, titleEl);
    pane.addEventListener('pointerdown', () => {
      if (!focused) void focusSurface(s.instance);
    });
    return pane;
  }

  function renderCanvas(flipFrom?: Map<string, DOMRect>): void {
    if (!canvas || !current) return;
    canvas.hidden = false;
    canvas.replaceChildren();
    cardEls = new Map();
    const emptyHost = root?.querySelector('[data-role="empty"]');
    if (emptyHost) emptyHost.remove();
    const surfaces = surfacesOf(current);
    if (!surfaces.length) { renderEmpty(); return; }
    for (const s of surfaces) {
      const card = buildCanvasCard(s);
      canvas.appendChild(card);
      cardEls.set(s.instance, card);
    }
    applyFrames();
    canvas.classList.remove('spaces-grid-enter');
    void canvas.offsetWidth;
    canvas.classList.add('spaces-grid-enter');
    if (flipFrom && !prefersReducedMotion()) {
      for (const [wid, el] of cardEls) {
        const prev = flipFrom.get(wid);
        if (!prev) continue;
        const now = el.getBoundingClientRect();
        const dx = prev.left - now.left, dy = prev.top - now.top;
        if (dx === 0 && dy === 0) continue;
        el.style.transform = `translate(${dx}px, ${dy}px)`;
        el.style.transition = 'none';
        requestAnimationFrame(() => {
          el.style.transition = 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease';
          el.style.transform = '';
          window.setTimeout(() => { el.style.transition = ''; }, 240);
        });
      }
    }
  }

  function renderFocusOrTiling(mode: SpaceMode | 'stacked'): void {
    if (!current) return;
    const layer = mode === 'tiling' ? tilingLayer : focusLayer;
    if (!layer) return;
    layer.replaceChildren();
    const surfaces = orderedSurfaces(current, mode);
    const mobile = mode === 'stacked';
    layer.classList.toggle('is-stacked', mode === 'stacked');
    layer.classList.toggle('is-focus', mode === 'focus');
    if (!surfaces.length) {
      const empty = document.createElement('div');
      empty.className = 'spaces-grid-state';
      empty.textContent = 'No surfaces in this Space yet.';
      layer.appendChild(empty);
      return;
    }
    if (mode === 'focus' && !mobile) {
      const rail = document.createElement('div');
      rail.className = 'spaces-focus-rail';
      for (const s of surfaces) {
        const tab = document.createElement('button');
        tab.type = 'button';
        tab.className = `spaces-focus-tab${current.focused === s.instance ? ' is-active' : ''}`;
        tab.textContent = surfaceTitle(s);
        tab.addEventListener('click', () => { void focusSurface(s.instance); });
        rail.appendChild(tab);
      }
      layer.appendChild(rail);
      const focused = surfaces.find((s) => s.instance === current?.focused) ?? surfaces[0];
      layer.appendChild(buildPane(focused, 'focus'));
      return;
    }
    if (mode === 'tiling') {
      const grid = document.createElement('div');
      grid.className = 'spaces-tiling-grid';
      for (const s of surfaces) grid.appendChild(buildPane(s, 'tiling'));
      layer.appendChild(grid);
      return;
    }
    // Deliberate mobile/stacked Focus fallback: every surface in one column,
    // focused surface first, with active-pane treatment retained.
    const note = document.createElement('p');
    note.className = 'spaces-mobile-fallback-note';
    note.textContent = 'Focus (stacked) — chosen for this screen width.';
    layer.appendChild(note);
    for (const s of surfaces) layer.appendChild(buildPane(s, 'stacked'));
  }

  function renderMode(flipFrom?: Map<string, DOMRect>): void {
    if (!root || !current) return;
    const mode = effectiveMode();
    const prevMode = root.dataset.renderMode;
    for (const instance of [...disposers.keys()]) disposeSurface(instance);
    cardEls = new Map();
    root.dataset.renderMode = mode;
    root.classList.toggle('is-mobile-stacked', mode === 'stacked');
    if (canvas) canvas.hidden = mode !== 'canvas';
    if (focusLayer) focusLayer.hidden = !(mode === 'focus' || mode === 'stacked');
    if (tilingLayer) tilingLayer.hidden = mode !== 'tiling';
    if (mode === 'canvas') {
      layout = resolveCurrent(current);
      if (prevMode !== 'canvas') initialCamera(metrics());
      renderCanvas(flipFrom);
    } else {
      if (focusLayer && (mode === 'focus' || mode === 'stacked')) {
        focusLayer.replaceChildren(); focusLayer.hidden = false;
        if (tilingLayer) tilingLayer.hidden = true;
        renderFocusOrTiling(mode);
      } else if (tilingLayer && mode === 'tiling') {
        tilingLayer.replaceChildren(); tilingLayer.hidden = false;
        if (focusLayer) focusLayer.hidden = true;
        renderFocusOrTiling(mode);
      }
    }
    renderToolbar();
    updateShellContext(current.focused ?? null);
  }

  /* ---------------- toolbar / workspace switching / overview ---------------- */

  function renderToolbar(): void {
    if (!current) return;
    if (workspaceSwitch) {
      workspaceSwitch.replaceChildren();
      const label = document.createElement('label');
      label.className = 'spaces-toolbar-label';
      label.textContent = 'Workspace';
      const select = document.createElement('select');
      select.className = 'spaces-workspace-select';
      select.setAttribute('aria-label', 'Switch Space workspace');
      const desktop = document.createElement('option');
      desktop.value = '__desktop__';
      desktop.textContent = 'Desktop (protected home)';
      select.appendChild(desktop);
      for (const sp of spacesList) {
        const opt = document.createElement('option');
        opt.value = sp.id;
        opt.textContent = sp.title;
        if (sp.id === current?.id) opt.selected = true;
        select.appendChild(opt);
      }
      select.addEventListener('change', () => {
        if (select.value === '__desktop__') { location.hash = '#/'; return; }
        location.hash = `#/m/_core/spaces?space=${select.value}`;
      });
      label.appendChild(select);
      workspaceSwitch.appendChild(label);
    }
    if (modeSwitch) {
      modeSwitch.replaceChildren();
      const modes: SpaceMode[] = ['canvas', 'focus', 'tiling'];
      const active = current.mode ?? 'canvas';
      for (const m of modes) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `spaces-toolbar-btn spaces-mode-btn${active === m ? ' is-active' : ''}`;
        b.dataset.mode = m;
        b.title = m === 'canvas' ? 'Camera Canvas' : m === 'focus' ? 'Focus mode' : 'Tiling mode';
        b.append(iconEl(m === 'canvas' ? 'grid_view' : m === 'focus' ? 'center_focus_strong' : 'grid_on'), document.createTextNode(m[0].toUpperCase() + m.slice(1)));
        b.addEventListener('click', () => { void setMode(m); });
        modeSwitch.appendChild(b);
      }
      if (isNarrow()) {
        const note = document.createElement('span');
        note.className = 'spaces-toolbar-note';
        note.textContent = 'Mobile: Focus/stacked';
        modeSwitch.appendChild(note);
      }
    }
  }

  async function refreshSpacesList(): Promise<void> {
    try {
      spacesList = (await host.api.get('/api/spaces') as { spaces: SpaceSummary[] }).spaces;
    } catch { /* the workspace switch simply stays empty */ }
    renderToolbar();
    void publishContext();
  }

  async function refreshFromShell(): Promise<void> {
    if (overviewOpen) { await refreshSpacesList(); renderOverview(); return; }
    if (current) { await openSpace(current.id, true); return; }
    await refreshSpacesList();
  }

  function setOverview(open: boolean): void {
    overviewOpen = open;
    updateHash();
    renderOverview();
  }

  function renderOverview(): void {
    if (!overviewLayer) return;
    overviewLayer.hidden = !overviewOpen;
    void publishContext();
    if (!overviewOpen) { overviewLayer.replaceChildren(); return; }
    overviewLayer.replaceChildren();
    const panel = document.createElement('div');
    panel.className = 'spaces-overview-panel';
    const head = document.createElement('header');
    head.className = 'spaces-overview-head';
    const h = document.createElement('h2');
    h.textContent = 'Spaces overview';
    const close = document.createElement('button');
    close.type = 'button'; close.className = 'spaces-toolbar-btn'; close.title = 'Close overview';
    close.appendChild(iconEl('close'));
    close.addEventListener('click', () => setOverview(false));
    head.append(h, close);
    const grid = document.createElement('div');
    grid.className = 'spaces-overview-grid';

    const desktopCard = document.createElement('article');
    desktopCard.className = 'spaces-overview-card is-protected';
    const dTitle = document.createElement('strong');
    dTitle.textContent = 'Desktop';
    const dSub = document.createElement('span');
    dSub.textContent = 'Protected home — not a deletable Space';
    const dOpen = document.createElement('button');
    dOpen.type = 'button'; dOpen.className = 'spaces-toolbar-btn';
    dOpen.append(iconEl('home'), document.createTextNode('Open Desktop'));
    dOpen.addEventListener('click', () => { location.hash = '#/'; });
    desktopCard.append(dTitle, dSub, dOpen);
    grid.appendChild(desktopCard);

    for (const sp of spacesList) {
      const card = document.createElement('article');
      card.className = 'spaces-overview-card';
      const t = document.createElement('strong');
      t.textContent = sp.title;
      const sub = document.createElement('span');
      sub.textContent = `${sp.widgetCount} widget${sp.widgetCount === 1 ? '' : 's'}`;
      const open = document.createElement('button');
      open.type = 'button'; open.className = 'spaces-toolbar-btn';
      open.append(iconEl('open_in_new'), document.createTextNode('Open'));
      open.addEventListener('click', () => { location.hash = `#/m/_core/spaces?space=${sp.id}`; });
      const del = document.createElement('button');
      del.type = 'button'; del.className = 'spaces-toolbar-btn spaces-overview-delete';
      del.title = `Delete ${sp.title}`;
      del.append(iconEl('delete'));
      let armed = false;
      del.addEventListener('click', () => {
        if (!armed) { armed = true; del.classList.add('is-armed'); window.setTimeout(() => { armed = false; del.classList.remove('is-armed'); }, 3000); return; }
        void (async () => {
          try {
            await host.api.del(`/api/spaces/${sp.id}`);
            if (current?.id === sp.id) { try { localStorage.removeItem('ca2-space'); } catch { /* ignore */ } }
            host.toast(`Deleted "${sp.title}".`, 'success');
            await refreshSpacesList();
            renderOverview();
          } catch (err) { host.toast(`Delete failed — ${err instanceof Error ? err.message : 'unknown error'}`, 'error'); }
        })();
      });
      card.append(t, sub, open, del);
      grid.appendChild(card);
    }
    panel.append(head, grid);
    overviewLayer.appendChild(panel);
  }

  /* ---------------- Add surface picker / opening behavior ---------------- */

  function closePicker(): void { picker?.remove(); picker = null; }

  async function addSurfaceAndOpen(owner: string, kind: 'app' | 'module-widget', widgetId: string | undefined, behavior: 'focus' | 'beside' | 'new-space', title?: string): Promise<void> {
    if (!current && behavior !== 'new-space') return;
    if (behavior === 'new-space') { await openInNewSpace(owner, kind, widgetId, title); return; }
    const space = current as SpaceFull;
    const base = slug(widgetId || owner.split('/').pop() || 'surface');
    let instance = base;
    for (let n = 2; surfacesOf(space).some((s) => s.instance === instance); n += 1) instance = `${base}-${n}`;
    const surface: Record<string, unknown> = { instance, owner, kind };
    if (kind === 'module-widget' && widgetId) surface.widgetId = widgetId;
    if (behavior === 'beside') {
      const slots = surfacesOf(space).map((s) => s.placement?.tiling?.slot ?? 0);
      surface.placement = { tiling: { slot: slots.length ? Math.max(...slots) + 1 : 0 } };
    }
    try {
      await host.api.post(`/api/spaces/${space.id}/surfaces`, { surface });
      const mode: SpaceMode = behavior === 'beside' ? 'tiling' : 'focus';
      const res = await host.api.post(`/api/spaces/${space.id}/mode`, { mode, focused: instance }) as { space: SpaceFull };
      current = res.space;
      layout = resolveCurrent(current);
      updateHash();
      updateShellContext(current.focused ?? null);
      renderMode();
      closePicker();
    } catch (err) {
      host.toast(`Surface not added — ${err instanceof Error ? err.message : 'unknown error'}`, 'error');
    }
  }

  async function openSurfacePicker(): Promise<void> {
    if (!current) return;
    if (picker) { closePicker(); return; }
    if (!modulesCache) {
      try { modulesCache = await host.api.modules() as unknown as ModuleLite[]; } catch { modulesCache = []; }
    }
    picker = document.createElement('div');
    picker.className = 'spaces-surface-picker';
    const head = document.createElement('header');
    head.className = 'spaces-surface-picker-head';
    const h = document.createElement('strong');
    h.textContent = 'Add a surface';
    const close = document.createElement('button');
    close.type = 'button'; close.className = 'spaces-widget-control-button'; close.title = 'Close';
    close.appendChild(iconEl('close'));
    close.addEventListener('click', () => closePicker());
    head.append(h, close);
    picker.appendChild(head);

    const row = (title: string, subtitle: string, iconName: string, owner: string, kind: 'app' | 'module-widget', widgetId?: string): HTMLElement => {
      const item = document.createElement('div');
      item.className = 'spaces-surface-picker-row';
      const ic = document.createElement('span');
      ic.className = 'spaces-surface-picker-icon';
      ic.appendChild(iconEl(iconName || 'widgets'));
      const copy = document.createElement('div');
      copy.className = 'spaces-surface-picker-copy';
      const t = document.createElement('strong'); t.textContent = title;
      const s = document.createElement('span'); s.textContent = subtitle;
      copy.append(t, s);
      const acts = document.createElement('div');
      acts.className = 'spaces-surface-picker-actions';
      const mk = (label: string, behavior: 'focus' | 'beside' | 'new-space'): HTMLButtonElement => {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'spaces-toolbar-btn';
        b.textContent = label;
        b.addEventListener('click', (e) => { e.stopPropagation(); void addSurfaceAndOpen(owner, kind, widgetId, behavior, title); });
        acts.appendChild(b);
        return b;
      };
      mk('Focused', 'focus');
      mk('Beside', 'beside');
      mk('New Space', 'new-space');
      item.append(ic, copy, acts);
      return item;
    };

    const apps = (modulesCache ?? []).filter((m) => (m.status ? m.status === 'loaded' : true) && m.shell?.application && m.hasView !== false);
    const appSection = document.createElement('div');
    appSection.className = 'spaces-surface-picker-section';
    const appTitle = document.createElement('h3'); appTitle.textContent = 'Apps';
    appSection.appendChild(appTitle);
    for (const m of apps) appSection.appendChild(row(m.title, `${m.id}${m.instances === 'singleton' ? ' · singleton' : ''}`, m.icon || 'apps', m.id, 'app'));
    picker.appendChild(appSection);

    const widgetSection = document.createElement('div');
    widgetSection.className = 'spaces-surface-picker-section';
    const wTitle = document.createElement('h3'); wTitle.textContent = 'Module widgets';
    widgetSection.appendChild(wTitle);
    for (const m of (modulesCache ?? []).filter((x) => (x.status ? x.status === 'loaded' : true))) {
      for (const w of m.widgets ?? []) {
        widgetSection.appendChild(row(w.title || w.id, `${m.id}:${w.id}${w.multiple === false ? ' · single-instance' : ''}`, w.icon || 'widgets', m.id, 'module-widget', w.id));
      }
    }
    picker.appendChild(widgetSection);

    const nativeSection = document.createElement('div');
    nativeSection.className = 'spaces-surface-picker-section';
    const nTitle = document.createElement('h3'); nTitle.textContent = 'Space-native widget';
    const nativeBtn = document.createElement('button');
    nativeBtn.type = 'button'; nativeBtn.className = 'spaces-toolbar-btn';
    nativeBtn.append(iconEl('sticky_note_2'), document.createTextNode('New note widget…'));
    nativeBtn.addEventListener('click', () => { closePicker(); promptAddWidget(); });
    nativeSection.append(nTitle, nativeBtn);
    picker.appendChild(nativeSection);

    root?.appendChild(picker);
  }

  /* ---------------- empty state ---------------- */

  function renderEmpty(): void {
    if (!root || !current) return;
    const space = current;
    const host2 = document.createElement('div');
    host2.className = 'spaces-empty-canvas';
    host2.dataset.role = 'empty';
    const seenKey = `ca2-space-seen-${space.id}`;
    let pristine = true;
    try { pristine = localStorage.getItem(seenKey) !== '1'; localStorage.setItem(seenKey, '1'); } catch { /* private mode */ }
    if (!pristine) host2.classList.add('is-final');
    const headline = document.createElement('h2');
    headline.className = 'spaces-empty-headline';
    headline.append(document.createTextNode('Just an empty space here'));
    const forNow = document.createElement('span');
    forNow.className = 'spaces-empty-fornow';
    forNow.textContent = 'for now';
    headline.appendChild(forNow);
    const sub = document.createElement('p');
    sub.className = 'spaces-empty-sub';
    sub.textContent = 'Tell your agent what to create — or try one of the examples:';
    const examples = document.createElement('div');
    examples.className = 'spaces-empty-examples';
    const addExample = (label: string, icon: string, color: string, run: () => void): void => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'spaces-empty-example';
      const chip = document.createElement('span');
      chip.className = 'spaces-empty-example-icon';
      chip.style.setProperty('--example-color', color);
      chip.appendChild(iconEl(icon));
      const text = document.createElement('span');
      text.textContent = label;
      b.append(chip, text);
      b.addEventListener('click', (e) => { e.stopPropagation(); run(); });
      examples.appendChild(b);
    };
    const installPreset = async (wid: string, file: string, size: string): Promise<void> => {
      try {
        const source = await host.api.moduleFile(`presets/${file}`);
        await host.api.post(`/api/spaces/${space.id}/widgets/${wid}`, { kind: 'code', content: source });
        const fresh = (await host.api.get(`/api/spaces/${space.id}`) as { space: SpaceFull }).space;
        const r = resolveCurrent(fresh);
        const placement = findFirstFitWidgetPlacement({ existingWidgetPositions: r.positions, existingWidgetSizes: r.renderedSizes, widgetSize: size });
        const tokens: Record<string, string> = {};
        const record: Record<string, { position: string; size: string }> = {};
        for (const s of surfacesOf(fresh)) {
          tokens[s.instance] = sizeToToken(normalizeWidgetSize(s.placement?.canvas?.size ?? (s.instance === wid ? size : undefined)));
          record[s.instance] = { position: positionToToken(s.instance === wid ? placement : (r.positions[s.instance] ?? { col: 0, row: 0 })), size: tokens[s.instance] };
        }
        const res = await host.api.post(`/api/spaces/${space.id}/layout`, { layout: record }) as { space: SpaceFull };
        current = res.space;
        layout = resolveCurrent(current);
        initialCamera(metrics());
        renderMode();
      } catch (err) {
        host.toast(`Example failed — ${err instanceof Error ? err.message : 'unknown error'}`, 'error');
      }
    };
    addExample('Clock', 'schedule', '#7ddcff', () => { void installPreset('clock', 'clock.ts', '4x3'); });
    addExample('Recent turns', 'history', '#94bcff', () => { void installPreset('trail', 'trail.ts', '8x2'); });
    addExample('Quick note', 'sticky_note_2', '#ffd08a', () => {
      void (async () => {
        try {
          await host.api.post(`/api/spaces/${space.id}/widgets/note`, { kind: 'yaml', content: 'title: "Quick note"\nbody: "A place for a thought. Edit me through the agent, or remove me from my card."\n' });
          const fresh = (await host.api.get(`/api/spaces/${space.id}`) as { space: SpaceFull }).space;
          current = fresh; layout = resolveCurrent(fresh); initialCamera(metrics()); renderMode();
        } catch (err) { host.toast(`Example failed — ${err instanceof Error ? err.message : 'unknown error'}`, 'error'); }
      })();
    });
    addExample('Ask the agent', 'smart_toy', '#8fd9b2', () => host.navigate('#/m/_core/agent'));
    host2.append(headline, sub, examples);
    host2.addEventListener('pointerdown', () => host2.classList.add('is-final'));
    root.appendChild(host2);
  }

  function promptAddWidget(): void {
    if (!current) return;
    const target = current;
    openNoteWidgetDialog((title, bodyText) => {
      void (async () => {
        try {
          const wid = slug(title);
          await host.api.post(`/api/spaces/${target.id}/widgets/${wid}`, { kind: 'yaml', content: `title: ${JSON.stringify(title)}\nbody: ${JSON.stringify(bodyText)}\n` });
          const fresh = (await host.api.get(`/api/spaces/${target.id}`) as { space: SpaceFull }).space;
          const r = resolveCurrent(fresh);
          const placement = findFirstFitWidgetPlacement({ existingWidgetPositions: r.positions, existingWidgetSizes: r.renderedSizes, widgetSize: 'medium' });
          const tokens: Record<string, string> = {};
          const record: Record<string, { position: string; size: string }> = {};
          for (const s of surfacesOf(fresh)) {
            tokens[s.instance] = s.instance === wid ? '6x3' : sizeToToken(normalizeWidgetSize(s.placement?.canvas?.size));
            record[s.instance] = { position: positionToToken(s.instance === wid ? placement : (r.positions[s.instance] ?? { col: 0, row: 0 })), size: tokens[s.instance] };
          }
          const res = await host.api.post(`/api/spaces/${target.id}/layout`, { layout: record }) as { space: SpaceFull };
          current = res.space;
          layout = resolveCurrent(current);
          renderMode();
        } catch (err) {
          host.toast(`Widget not added — ${err instanceof Error ? err.message : 'unknown error'}`, 'error');
        }
      })();
    });
  }

  /* ---------------- space loading / deep links ---------------- */

  async function applyDeepLink(space: SpaceFull): Promise<SpaceFull> {
    const wantedSurface = routeParam('surface');
    const wantedMode = routeParam('mode');
    let next = space;
    const surfaceExists = wantedSurface ? surfacesOf(space).some((s) => s.instance === wantedSurface) : false;
    const modeValid = wantedMode === 'canvas' || wantedMode === 'focus' || wantedMode === 'tiling';
    const targetFocused = surfaceExists && wantedSurface ? wantedSurface : next.focused ?? null;
    if (modeValid && (wantedMode !== next.mode || (surfaceExists && wantedSurface !== next.focused))) {
      const res = await host.api.post(`/api/spaces/${space.id}/mode`, { mode: wantedMode, focused: targetFocused }) as { space: SpaceFull };
      next = res.space;
    } else if (surfaceExists && wantedSurface && wantedSurface !== next.focused) {
      const res = await host.api.post(`/api/spaces/${space.id}/focus`, { instance: wantedSurface }) as { space: SpaceFull };
      next = res.space;
    }
    return next;
  }

  async function openSpace(id: string, keepCamera = false): Promise<void> {
    const res = await host.api.get(`/api/spaces/${id}`) as { space: SpaceFull };
    current = await applyDeepLink(res.space);
    layout = resolveCurrent(current);
    try { localStorage.setItem('ca2-space', current.id); } catch { /* private mode */ }
    await refreshSpacesList();
    updateHash();
    updateShellContext(routeParam('surface'));
    if (!keepCamera) initialCamera(metrics());
    renderMode();
  }

  const onSpaceChanged = (raw: unknown): void => {
    const detail = raw as { id?: string; reload?: boolean; resetCamera?: boolean } | undefined;
    if (!detail?.id) return;
    if (detail.id !== current?.id) { void openSpace(detail.id); return; }
    if (detail.reload) {
      void (async () => {
        const fresh = (await host.api.get(`/api/spaces/${detail.id}`) as { space: SpaceFull }).space;
        current = fresh;
        layout = resolveCurrent(fresh);
        if (detail.resetCamera) initialCamera(metrics());
        renderMode();
      })();
    }
  };
  const onHashChange = (): void => {
    const wantsOverview = /[?&]overview=1/.test(location.hash);
    if (wantsOverview) { overviewOpen = true; renderOverview(); }
    else if (overviewOpen) { overviewOpen = false; renderOverview(); }
    const id = routeSpaceId();
    if (!id) { if (wantsOverview) renderOverview(); return; }
    if (id !== current?.id) void openSpace(id);
    else {
      const wantedSurface = routeParam('surface');
      const wantedMode = routeParam('mode');
      const surfaceValid = wantedSurface ? surfacesOf(current).some((s) => s.instance === wantedSurface) : false;
      const modeValid = wantedMode === 'canvas' || wantedMode === 'focus' || wantedMode === 'tiling';
      if ((surfaceValid && current.focused !== wantedSurface) || (modeValid && current.mode !== wantedMode)) {
        void applyDeepLink(current).then((next) => { current = next; updateHash(); updateShellContext(next.focused ?? null); renderMode(); });
      } else {
        // A bare #/m/_core/spaces (dock/Back/menus) restores the persisted
        // Space and mode — make the address bar tell the same truth.
        updateHash();
      }
      if (wantsOverview) renderOverview();
    }
  };
  const onResize = (): void => {
    if (!current) return;
    if (effectiveMode() === 'canvas') { clampCamera(metrics()); applyFrames(); }
    else renderMode();
  };

  /* ---------------- focus movement / workspace switching keys ---------------- */

  function cycleFocus(delta: number): void {
    if (!current) return;
    const mode = effectiveMode();
    const ordered = orderedSurfaces(current, mode === 'canvas' ? 'canvas' : mode);
    if (!ordered.length) return;
    const at = ordered.findIndex((s) => s.instance === current?.focused);
    const next = ordered[(Math.max(0, at) + delta + ordered.length) % ordered.length];
    if (next) void focusSurface(next.instance);
  }

  function installKeys(): void {
    keyHandler = (e: KeyboardEvent): void => {
      if (!current || !root || root.hidden) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return;
      if (!(e.altKey || e.metaKey)) return;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); cycleFocus(1); return; }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); cycleFocus(-1); return; }
      if (/^[1-9]$/.test(e.key)) {
        const idx = Number(e.key) - 1;
        const sp = spacesList[idx];
        if (sp) { e.preventDefault(); location.hash = `#/m/_core/spaces?space=${sp.id}`; }
      }
    };
    window.addEventListener('keydown', keyHandler);
  }

  /* ---------------- mount / unmount ---------------- */

  return {
    mount(el: HTMLElement): void {
      disposed = false;
      live = true;
      root = el;
      canvas = el.querySelector('[data-role="canvas"]');
      focusLayer = el.querySelector('[data-role="focus-layer"]');
      tilingLayer = el.querySelector('[data-role="tiling-layer"]');
      overviewLayer = el.querySelector('[data-role="overview"]');
      workspaceSwitch = el.querySelector('[data-role="workspace-switch"]');
      modeSwitch = el.querySelector('[data-role="mode-switch"]');
      if (!canvas) return;
      canvas.addEventListener('pointerdown', (down) => {
        if (down.button !== 0 || down.target !== canvas) return;
        const startX = down.clientX, startY = down.clientY;
        const camStart = { ...camera };
        canvas?.classList.add('is-panning');
        const onMove = (e: PointerEvent): void => {
          camera = { x: camStart.x + (e.clientX - startX), y: camStart.y + (e.clientY - startY) };
          clampCamera(metrics());
          applyFrames();
        };
        const onUp = (): void => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onUp);
          canvas?.classList.remove('is-panning');
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
      });
      canvas.addEventListener('wheel', (e) => {
        if (!current || !surfacesOf(current).length || canvas?.hidden) return;
        e.preventDefault();
        camera = { x: camera.x - e.deltaX, y: camera.y - e.deltaY };
        clampCamera(metrics());
        applyFrames();
      }, { passive: false });
      offSpaceChanged = host.events.on(SPACE_CHANGED_EVENT, onSpaceChanged);
      offRefresh = host.events.on('spaces.refresh', () => { void refreshFromShell(); });
      window.addEventListener('hashchange', onHashChange);
      window.addEventListener('resize', onResize);
      installKeys();

      const addBtn = el.querySelector('[data-role="add-widget"]') as HTMLButtonElement | null;
      addBtn?.addEventListener('click', () => { void openSurfacePicker(); });
      const overviewToggle = el.querySelector('[data-role="overview-toggle"]') as HTMLButtonElement | null;
      overviewToggle?.addEventListener('click', () => {
        setOverview(!overviewOpen);
        if (overviewOpen) void refreshSpacesList().then(() => renderOverview());
      });

      const loading = document.createElement('div');
      loading.className = 'spaces-grid-state';
      loading.textContent = 'Loading your space…';
      canvas.appendChild(loading);
      void (async () => {
        try {
          if (/[?&]overview=1/.test(location.hash)) { overviewOpen = true; await refreshSpacesList(); renderOverview(); }
          else await refreshSpacesList();
          const target = routeSpaceId();
          if (target) { await openSpace(target); return; }
          const list = (await host.api.get('/api/spaces') as { spaces: { id: string }[] }).spaces;
          if (list.length) await openSpace(list[0].id);
          else { canvas?.replaceChildren(); }
        } catch {
          if (canvas) { canvas.replaceChildren(); const err = document.createElement('div'); err.className = 'spaces-grid-state'; err.textContent = 'Spaces could not be loaded.'; canvas.appendChild(err); }
        }
      })();
    },
    unmount(): void {
      disposed = true;
      live = false;
      closePicker();
      for (const instance of [...disposers.keys()]) disposeSurface(instance);
      offSpaceChanged?.(); offSpaceChanged = null;
      offRefresh?.(); offRefresh = null;
      window.removeEventListener('hashchange', onHashChange);
      window.removeEventListener('resize', onResize);
      if (keyHandler) { window.removeEventListener('keydown', keyHandler); keyHandler = null; }
      try { if (host.shell.activeSpace()?.id === current?.id) host.shell.setActiveSpace(null); } catch { /* older host */ }
      host.shell.clearContext('spaces');
      root = null; canvas = null; focusLayer = null; tilingLayer = null; overviewLayer = null;
      workspaceSwitch = null; modeSwitch = null; current = null; cardEls = new Map();
    },
  };
}

import type { ModuleHostApi, ModuleStore } from 'ca:host';
import { resolveSpaceLayout, findFirstFitWidgetPlacement, positionToToken, sizeToToken, normalizeWidgetSize } from './layout.js';
import { renderMarkdown } from './markdown.js';
import { SPACE_CHANGED_EVENT } from './events.js';

// The spaces canvas (Fidelity Step 5): v1's camera canvas restored.
// Cards are absolutely-positioned frames computed from the centered
// logical coordinate system through a camera offset — the layout
// engine's signed world is the world, not a normalized flow grid.
// Navigation is the camera: background-drag pan, wheel pan in both
// axes, and a default framing that centers the content horizontally
// with its top row under the shell bar. Widget drags and resizes are
// live (the card follows the pointer; the grid overlay shows the
// steps), resolving through the ported layout engine on release and
// persisting to space.yaml. The space's own header (rename, icon/
// color, instructions, share/rearrange/clear) lives in the shell
// header's bar_start cluster — see header.ts; this view is canvas-only,
// as v1's routed spaces page was.

interface WidgetDescriptor { id: string; kind: 'yaml' | 'code'; meta: Record<string, unknown> }
interface SpaceFull {
  id: string; title: string; icon: string; color: string; instructions: string;
  widgets: WidgetDescriptor[];
  layout: Record<string, { position?: string; size?: string; minimized?: boolean }>;
}

interface Metrics {
  colWidth: number; rowHeight: number; gap: number;
  colStep: number; rowStep: number; viewportWidth: number; viewportHeight: number;
}
interface Bounds { minCol: number; maxCol: number; minRow: number; maxRow: number }

const MIN_VISIBLE_EDGE = 1; // GRID_CAMERA_MIN_VISIBLE_EDGE_COLS/ROWS in v1

interface WidgetDefinitionShape {
  title?: string;
  mount(el: HTMLElement, ctx: { host: ModuleHostApi; spaceId: string; widgetId: string }): void | (() => void);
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

export function createStore(host: ModuleHostApi): ModuleStore {
  let root: HTMLElement | null = null;
  let canvas: HTMLElement | null = null;
  let current: SpaceFull | null = null;
  let disposers = new Map<string, (() => void)[]>();
  let cardEls = new Map<string, HTMLElement>();
  let camera = { x: 0, y: 0 };
  let layout: ReturnType<typeof resolveSpaceLayout> | null = null;
  let sizeTokens: Record<string, string> = {};
  let disposed = false;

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

  function resolveCurrent(space: SpaceFull) {
    const widgetPositions: Record<string, unknown> = {};
    const widgetSizes: Record<string, unknown> = {};
    const minimizedWidgetIds: string[] = [];
    sizeTokens = {};
    for (const w of space.widgets) {
      widgetPositions[w.id] = space.layout[w.id]?.position;
      widgetSizes[w.id] = space.layout[w.id]?.size;
      sizeTokens[w.id] = sizeToToken(normalizeWidgetSize(space.layout[w.id]?.size));
      if (space.layout[w.id]?.minimized) minimizedWidgetIds.push(w.id);
    }
    return resolveSpaceLayout({ widgetIds: space.widgets.map((w) => w.id), widgetPositions, widgetSizes, minimizedWidgetIds });
  }

  function contentBounds(): Bounds | null {
    if (!layout || !current || !current.widgets.length) return null;
    const b: Bounds = { minCol: Infinity, maxCol: -Infinity, minRow: Infinity, maxRow: -Infinity };
    for (const w of current.widgets) {
      const p = layout.positions[w.id]; const s = layout.renderedSizes[w.id];
      if (!p || !s) continue;
      b.minCol = Math.min(b.minCol, p.col); b.maxCol = Math.max(b.maxCol, p.col + s.cols);
      b.minRow = Math.min(b.minRow, p.row); b.maxRow = Math.max(b.maxRow, p.row + s.rows);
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
    const bar = document.querySelector('.menu-bar');
    const barBottom = bar ? bar.getBoundingClientRect().bottom : 0;
    const canvasTop = canvas ? canvas.getBoundingClientRect().top : 0;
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

  function disposeWidget(wid: string): void {
    for (const d of disposers.get(wid) ?? []) { try { d(); } catch { /* a widget's cleanup never breaks the canvas */ } }
    disposers.delete(wid);
  }

  async function persistLayout(out: ReturnType<typeof resolveSpaceLayout>, tokens: Record<string, string>): Promise<void> {
    if (!current) return;
    const space = current;
    const record: Record<string, { position: string; size: string; minimized?: boolean }> = {};
    for (const w of space.widgets) {
      const p = out.positions[w.id];
      if (!p) continue;
      record[w.id] = { position: positionToToken(p), size: tokens[w.id] ?? sizeTokens[w.id], ...(out.minimizedMap[w.id] ? { minimized: true } : {}) };
    }
    const rects = new Map<string, DOMRect>();
    for (const [wid, el] of cardEls) rects.set(wid, el.getBoundingClientRect());
    const res = await host.api.post(`/api/spaces/${space.id}/layout`, { layout: record }) as { space: SpaceFull };
    current = res.space;
    layout = resolveCurrent(current);
    render(rects);
  }

  function resolvedWith(patch: Parameters<typeof resolveSpaceLayout>[0]): ReturnType<typeof resolveSpaceLayout> {
    if (!current) throw new Error('no space');
    const widgetPositions: Record<string, unknown> = {};
    const widgetSizes: Record<string, unknown> = {};
    const minimizedWidgetIds: string[] = [];
    for (const w of current.widgets) {
      widgetPositions[w.id] = current.layout[w.id]?.position;
      widgetSizes[w.id] = current.layout[w.id]?.size;
      if (current.layout[w.id]?.minimized) minimizedWidgetIds.push(w.id);
    }
    return resolveSpaceLayout({ widgetIds: current.widgets.map((w) => w.id), widgetPositions, widgetSizes, minimizedWidgetIds, ...patch });
  }

  /* ---------------- widget bodies ---------------- */

  function mountBody(w: WidgetDescriptor, target: HTMLElement, titleEl: HTMLElement): void {
    if (!current) return;
    const space = current;
    disposeWidget(w.id);
    target.replaceChildren();
    if (w.kind === 'code') {
      const loading = document.createElement('div');
      loading.className = 'spaces-widget-placeholder';
      loading.textContent = 'Loading widget...';
      target.appendChild(loading);
      void (async () => {
        try {
          const mod = await import(`/api/spaces/${space.id}/widgets/${w.id}/compiled`) as { default?: WidgetDefinitionShape };
          const def = mod.default;
          if (!def || typeof def.mount !== 'function') throw new Error('widget has no defineWidget default export');
          if (disposed || current !== space) return;
          target.replaceChildren();
          const cleanup = def.mount(target, { host, spaceId: space.id, widgetId: w.id });
          if (typeof cleanup === 'function') disposers.set(w.id, [cleanup]);
          if (def.title) titleEl.textContent = def.title;
        } catch (err) {
          if (disposed) return;
          target.replaceChildren();
          const card = target.closest('.spaces-widget-card');
          card?.classList.add('is-error');
          const flag = document.createElement('div');
          flag.className = 'spaces-widget-placeholder';
          flag.textContent = `Widget failed to load — ${err instanceof Error ? err.message.split('\n')[0] : 'unknown error'}`;
          target.appendChild(flag);
        }
      })();
      return;
    }
    // YAML widgets: the body is markdown content (v1's widget type
    // system), with an optional link row. Arbitrary renderer functions
    // were v1's YAML form; in 2.0 that power is what code widgets are.
    const bodyText = typeof w.meta.body === 'string' ? w.meta.body : '';
    if (bodyText) target.appendChild(renderMarkdown(bodyText));
    if (typeof w.meta.link === 'string' && w.meta.link) {
      const a = document.createElement('a');
      a.href = w.meta.link; a.target = '_blank'; a.rel = 'noreferrer';
      a.className = 'spaces-widget-link';
      a.textContent = bodyText ? 'Open link' : w.meta.link;
      target.appendChild(a);
    }
    if (!bodyText && !w.meta.link) {
      const p = document.createElement('div');
      p.className = 'spaces-widget-placeholder';
      p.textContent = 'Empty widget.';
      target.appendChild(p);
    }
  }

  /* ---------------- cards ---------------- */

  function buildCard(w: WidgetDescriptor): HTMLElement {
    const space = current as SpaceFull;
    const minimized = Boolean(layout?.minimizedMap[w.id]);
    const card = document.createElement('article');
    card.className = `spaces-widget-card${minimized ? ' is-minimized' : ''}`;
    card.dataset.widgetId = w.id;

    const controls = document.createElement('div');
    controls.className = 'spaces-widget-card-controls';
    const reloadBtn = document.createElement('button');
    reloadBtn.type = 'button';
    reloadBtn.className = 'spaces-widget-control-button';
    reloadBtn.title = 'Reload widget';
    reloadBtn.appendChild(iconEl('refresh'));
    const titleEl = document.createElement('span');
    titleEl.className = 'spaces-widget-card-title';
    const metaName = typeof w.meta.name === 'string' ? w.meta.name : (typeof w.meta.title === 'string' ? w.meta.title : '');
    titleEl.textContent = metaName || w.id;
    const spacer = document.createElement('span');
    spacer.className = 'spaces-widget-controls-spacer';
    const minBtn = document.createElement('button');
    minBtn.type = 'button';
    minBtn.className = 'spaces-widget-control-button';
    minBtn.title = minimized ? 'Restore widget' : 'Minimize widget';
    minBtn.appendChild(iconEl(minimized ? 'add' : 'remove'));
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'spaces-widget-control-button';
    closeBtn.title = 'Remove widget';
    closeBtn.appendChild(iconEl('close'));
    controls.append(reloadBtn, titleEl, spacer, minBtn, closeBtn);

    const body = document.createElement('div');
    body.className = 'spaces-widget-card-body';
    const target = document.createElement('div');
    target.className = 'spaces-widget-render-target';
    body.appendChild(target);

    const handle = document.createElement('div');
    handle.className = 'spaces-widget-resize-handle';
    handle.title = 'Resize widget';

    card.append(controls, body, handle);
    mountBody(w, target, titleEl);

    reloadBtn.addEventListener('click', (e) => { e.stopPropagation(); mountBody(w, target, titleEl); });
    minBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const out = resolvedWith({ anchorWidgetId: w.id, anchorMinimized: !minimized });
      void persistLayout(out, { ...sizeTokens });
    });
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      void (async () => {
        try {
          await host.api.del(`/api/spaces/${space.id}/widgets/${w.id}`);
          disposeWidget(w.id);
          const fresh = (await host.api.get(`/api/spaces/${space.id}`) as { space: SpaceFull }).space;
          current = fresh;
          layout = resolveCurrent(fresh);
          render();
          host.toast(`Removed "${titleEl.textContent}".`, 'success');
        } catch (err) {
          host.toast(`Remove failed — ${err instanceof Error ? err.message : 'unknown error'}`, 'error');
        }
      })();
    });

    // Live drag by the control bar (buttons fenced off above by their
    // own handlers + the target check here).
    controls.addEventListener('pointerdown', (down) => {
      if (down.button !== 0) return;
      if ((down.target as HTMLElement).closest('button')) return;
      down.preventDefault();
      beginMove(w.id, card, down);
    });
    handle.addEventListener('pointerdown', (down) => {
      if (down.button !== 0) return;
      down.preventDefault();
      down.stopPropagation();
      beginResize(w.id, card, down);
    });
    return card;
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
      // Edge nudge: hold the card near an edge and the world travels.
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

  /* ---------------- render ---------------- */

  function render(flipFrom?: Map<string, DOMRect>): void {
    if (!canvas || !current) return;
    for (const wid of [...disposers.keys()]) disposeWidget(wid);
    canvas.replaceChildren();
    cardEls = new Map();
    const emptyHost = root?.querySelector('[data-role="empty"]');
    if (emptyHost) emptyHost.remove();
    if (!current.widgets.length) { renderEmpty(); return; }
    for (const w of current.widgets) {
      const card = buildCard(w);
      canvas.appendChild(card);
      cardEls.set(w.id, card);
    }
    applyFrames();
    canvas.classList.remove('spaces-grid-enter');
    void canvas.offsetWidth;
    canvas.classList.add('spaces-grid-enter');
    if (flipFrom) {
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
        for (const w of fresh.widgets) {
          tokens[w.id] = sizeToToken(normalizeWidgetSize(fresh.layout[w.id]?.size ?? (w.id === wid ? size : undefined)));
          record[w.id] = { position: positionToToken(w.id === wid ? placement : (r.positions[w.id] ?? { col: 0, row: 0 })), size: tokens[w.id] };
        }
        const res = await host.api.post(`/api/spaces/${space.id}/layout`, { layout: record }) as { space: SpaceFull };
        current = res.space;
        layout = resolveCurrent(current);
        initialCamera(metrics());
        render();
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
          current = fresh; layout = resolveCurrent(fresh); initialCamera(metrics()); render();
        } catch (err) { host.toast(`Example failed — ${err instanceof Error ? err.message : 'unknown error'}`, 'error'); }
      })();
    });
    addExample('Ask the agent', 'smart_toy', '#8fd9b2', () => host.navigate('#/m/_core/agent-page'));
    host2.append(headline, sub, examples);
    host2.addEventListener('pointerdown', () => host2.classList.add('is-final'));
    root.appendChild(host2);
  }

  /* ---------------- space loading ---------------- */

  async function openSpace(id: string, keepCamera = false): Promise<void> {
    const res = await host.api.get(`/api/spaces/${id}`) as { space: SpaceFull };
    current = res.space;
    layout = resolveCurrent(current);
    try { localStorage.setItem('ca2-space', id); } catch { /* private mode */ }
    const want = `#/m/_core/spaces?space=${id}`;
    if (location.hash !== want) history.replaceState(null, '', want);
    window.dispatchEvent(new CustomEvent(SPACE_CHANGED_EVENT, { detail: { id } }));
    if (!keepCamera) initialCamera(metrics());
    render();
  }

  function routeSpaceId(): string | null {
    const m = /[?&]space=([a-z0-9][a-z0-9-_]*)/.exec(location.hash);
    return m ? m[1] : null;
  }

  const onSpaceChanged = (e: Event): void => {
    const detail = (e as CustomEvent).detail as { id?: string; reload?: boolean; resetCamera?: boolean } | undefined;
    if (!detail?.id) return;
    if (detail.id !== current?.id) { void openSpace(detail.id); return; }
    if (detail.reload) {
      void (async () => {
        const fresh = (await host.api.get(`/api/spaces/${detail.id}`) as { space: SpaceFull }).space;
        current = fresh;
        layout = resolveCurrent(fresh);
        if (detail.resetCamera) initialCamera(metrics());
        render();
      })();
    }
  };
  const onHashChange = (): void => {
    const id = routeSpaceId();
    if (id && id !== current?.id) void openSpace(id);
  };
  const onResize = (): void => { if (current) { clampCamera(metrics()); applyFrames(); } };

  return {
    mount(el: HTMLElement): void {
      disposed = false;
      root = el;
      canvas = el.querySelector('[data-role="canvas"]');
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
        if (!current?.widgets.length) return;
        e.preventDefault();
        camera = { x: camera.x - e.deltaX, y: camera.y - e.deltaY };
        clampCamera(metrics());
        applyFrames();
      }, { passive: false });
      window.addEventListener(SPACE_CHANGED_EVENT, onSpaceChanged);
      window.addEventListener('hashchange', onHashChange);
      window.addEventListener('resize', onResize);

      const addBtn = el.querySelector('[data-role="add-widget"]') as HTMLButtonElement | null;
      addBtn?.addEventListener('click', () => {
        if (!current) return;
        const title = window.prompt('Widget title:');
        if (!title) return;
        const bodyText = window.prompt('Widget text:') ?? '';
        const space = current;
        void (async () => {
          try {
            const wid = slug(title);
            await host.api.post(`/api/spaces/${space.id}/widgets/${wid}`, { kind: 'yaml', content: `title: ${JSON.stringify(title)}\nbody: ${JSON.stringify(bodyText)}\n` });
            const fresh = (await host.api.get(`/api/spaces/${space.id}`) as { space: SpaceFull }).space;
            const r = resolveCurrent(fresh);
            const placement = findFirstFitWidgetPlacement({ existingWidgetPositions: r.positions, existingWidgetSizes: r.renderedSizes, widgetSize: 'medium' });
            const tokens: Record<string, string> = {};
            const record: Record<string, { position: string; size: string }> = {};
            for (const w of fresh.widgets) {
              tokens[w.id] = w.id === wid ? '6x3' : sizeToToken(normalizeWidgetSize(fresh.layout[w.id]?.size));
              record[w.id] = { position: positionToToken(w.id === wid ? placement : (r.positions[w.id] ?? { col: 0, row: 0 })), size: tokens[w.id] };
            }
            const res = await host.api.post(`/api/spaces/${space.id}/layout`, { layout: record }) as { space: SpaceFull };
            current = res.space;
            layout = resolveCurrent(current);
            render();
          } catch (err) {
            host.toast(`Widget not added — ${err instanceof Error ? err.message : 'unknown error'}`, 'error');
          }
        })();
      });

      // Loading state until the first record lands (v1's grid state).
      const loading = document.createElement('div');
      loading.className = 'spaces-grid-state';
      loading.textContent = 'Loading your space…';
      canvas.appendChild(loading);
      void (async () => {
        try {
          const target = routeSpaceId() ?? (() => { try { return localStorage.getItem('ca2-space'); } catch { return null; } })();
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
      for (const wid of [...disposers.keys()]) disposeWidget(wid);
      window.removeEventListener(SPACE_CHANGED_EVENT, onSpaceChanged);
      window.removeEventListener('hashchange', onHashChange);
      window.removeEventListener('resize', onResize);
      root = null; canvas = null; current = null; cardEls = new Map();
    },
  };
}

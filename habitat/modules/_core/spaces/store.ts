import type { ModuleHostApi, ModuleStore } from 'ca:host';
import { resolveSpaceLayout, findFirstFitWidgetPlacement, positionToToken, sizeToToken, normalizeWidgetSize } from './layout.js';

// The spaces canvas (Phase 3 Step 2). Spaces and their layout are
// FILES in the writable layer — this store is a projection of the
// backend's spaces index, and every drag/resize lands back in
// space.yaml through the layout endpoint, resolved by the ported v1
// layout engine so the record always matches what's rendered.

interface SpaceSummary { id: string; title: string; widgetCount: number }
interface WidgetDescriptor { id: string; kind: 'yaml' | 'code'; meta: Record<string, unknown> }
interface SpaceFull {
  id: string; title: string; instructions: string;
  widgets: WidgetDescriptor[];
  layout: Record<string, { position?: string; size?: string }>;
}

const SIZE_PRESETS = ['small', 'medium', 'large', 'tall', 'full'];
const ROW_PX = 72;

interface WidgetDefinitionShape {
  title?: string;
  mount(el: HTMLElement, ctx: { host: ModuleHostApi; spaceId: string; widgetId: string }): void | (() => void);
}

export function createStore(host: ModuleHostApi): ModuleStore {
  let root: HTMLElement | null = null;
  let current: SpaceFull | null = null;
  let disposers: (() => void)[] = [];

  const $ = <T extends Element = HTMLElement>(sel: string): T | null => root?.querySelector(sel) as T | null;

  function slug(text: string): string {
    return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'widget';
  }

  async function persistLayout(space: SpaceFull, positions: Record<string, { col: number; row: number }>, sizes: Record<string, unknown>): Promise<void> {
    const layout: Record<string, { position: string; size: string }> = {};
    for (const w of space.widgets) {
      const p = positions[w.id];
      if (!p) continue;
      layout[w.id] = { position: positionToToken(p), size: sizeToToken(sizes[w.id]) };
    }
    const res = await host.api.post(`/api/spaces/${space.id}/layout`, { layout }) as { space: SpaceFull };
    current = res.space;
    render();
  }

  function resolved(space: SpaceFull) {
    const widgetPositions: Record<string, unknown> = {};
    const widgetSizes: Record<string, unknown> = {};
    for (const w of space.widgets) {
      widgetPositions[w.id] = space.layout[w.id]?.position;
      widgetSizes[w.id] = space.layout[w.id]?.size;
    }
    return { widgetPositions, widgetSizes, ...resolveSpaceLayout({ widgetIds: space.widgets.map((w) => w.id), widgetPositions, widgetSizes }) };
  }

  function render(): void {
    const canvas = $<HTMLElement>('[data-role="canvas"]');
    const note = $<HTMLElement>('[data-role="note"]');
    if (!canvas || !current) return;
    for (const dispose of disposers) { try { dispose(); } catch { /* a widget's cleanup never breaks the canvas */ } }
    disposers = [];
    canvas.replaceChildren();
    if (note) note.textContent = current.instructions ? `Agent instructions ride this space's turns.` : '';
    const space = current;
    if (!space.widgets.length) {
      const empty = document.createElement('div');
      empty.className = 'spaces-empty';
      empty.textContent = 'This space has no widgets yet — add one from the toolbar.';
      canvas.appendChild(empty);
      return;
    }
    const { positions, renderedSizes } = resolved(space);
    let minCol = Infinity, minRow = Infinity, maxCol = -Infinity;
    for (const w of space.widgets) {
      const p = positions[w.id]; const s = renderedSizes[w.id];
      if (!p || !s) continue;
      minCol = Math.min(minCol, p.col); minRow = Math.min(minRow, p.row);
      maxCol = Math.max(maxCol, p.col + s.cols);
    }
    const cols = Math.max(12, maxCol - minCol);
    canvas.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
    for (const w of space.widgets) {
      const p = positions[w.id]; const s = renderedSizes[w.id];
      if (!p || !s) continue;
      const cell = document.createElement('div');
      cell.className = 'spaces-widget';
      cell.style.gridColumn = `${p.col - minCol + 1} / span ${s.cols}`;
      cell.style.gridRow = `${p.row - minRow + 1} / span ${s.rows}`;

      const head = document.createElement('div');
      head.className = 'spaces-widget-head';
      const title = document.createElement('span');
      title.className = 'spaces-widget-title';
      title.textContent = typeof w.meta.title === 'string' ? w.meta.title : w.id;
      const sizeSel = document.createElement('select');
      sizeSel.className = 'spaces-widget-size';
      const currentToken = sizeToToken(s);
      for (const opt of [...SIZE_PRESETS, currentToken]) {
        if (opt !== currentToken && SIZE_PRESETS.includes(opt) === false) continue;
        const o = document.createElement('option');
        o.value = opt; o.textContent = opt;
        if (opt === currentToken || normalizeWidgetSize(opt).cols === s.cols && normalizeWidgetSize(opt).rows === s.rows && SIZE_PRESETS.includes(opt)) o.selected = true;
        sizeSel.appendChild(o);
      }
      sizeSel.value = SIZE_PRESETS.find((preset) => { const n = normalizeWidgetSize(preset); return n.cols === s.cols && n.rows === s.rows; }) ?? currentToken;
      sizeSel.addEventListener('change', () => {
        const r = resolved(space);
        const out = resolveSpaceLayout({ widgetIds: space.widgets.map((x) => x.id), widgetPositions: r.widgetPositions, widgetSizes: r.widgetSizes, anchorWidgetId: w.id, anchorSize: sizeSel.value });
        void persistLayout(space, out.positions, out.renderedSizes);
      });
      head.append(title, sizeSel);

      const body = document.createElement('div');
      body.className = 'spaces-widget-body';
      if (w.kind === 'code') {
        // Code widgets (Step 3): the compiled module's default export is
        // a defineWidget definition; mount it into the cell body. A
        // compile or runtime failure flags the cell — never the canvas.
        body.textContent = 'Loading widget…';
        void (async () => {
          try {
            const mod = await import(`/api/spaces/${space.id}/widgets/${w.id}/compiled`) as { default?: WidgetDefinitionShape };
            const def = mod.default;
            if (!def || typeof def.mount !== 'function') throw new Error('widget has no defineWidget default export');
            body.replaceChildren();
            const cleanup = def.mount(body, { host, spaceId: space.id, widgetId: w.id });
            if (typeof cleanup === 'function') disposers.push(cleanup);
            if (def.title) title.textContent = def.title;
          } catch (err) {
            body.replaceChildren();
            const flag = document.createElement('span');
            flag.className = 'spaces-widget-code';
            flag.textContent = `⚠ widget failed to load — ${err instanceof Error ? err.message.split('\n')[0] : 'unknown error'}`;
            body.appendChild(flag);
          }
        })();
      } else if (typeof w.meta.link === 'string') {
        const a = document.createElement('a');
        a.href = w.meta.link; a.target = '_blank'; a.rel = 'noreferrer';
        a.textContent = typeof w.meta.body === 'string' ? w.meta.body : w.meta.link;
        body.appendChild(a);
      } else {
        body.textContent = typeof w.meta.body === 'string' ? w.meta.body : '';
      }
      cell.append(head, body);
      canvas.appendChild(cell);

      // Drag by the header: on release, snap to the target cell and let
      // the engine resolve collisions with this widget as the anchor.
      head.addEventListener('pointerdown', (down) => {
        if ((down.target as HTMLElement).tagName === 'SELECT') return;
        const startX = down.clientX, startY = down.clientY;
        const cellW = canvas.clientWidth / cols;
        const onUp = (up: PointerEvent) => {
          window.removeEventListener('pointerup', onUp);
          const dCol = Math.round((up.clientX - startX) / Math.max(24, cellW));
          const dRow = Math.round((up.clientY - startY) / (ROW_PX + 10));
          if (dCol === 0 && dRow === 0) return;
          const r = resolved(space);
          const out = resolveSpaceLayout({ widgetIds: space.widgets.map((x) => x.id), widgetPositions: r.widgetPositions, widgetSizes: r.widgetSizes, anchorWidgetId: w.id, anchorPosition: { col: p.col + dCol, row: p.row + dRow } });
          void persistLayout(space, out.positions, out.renderedSizes);
        };
        window.addEventListener('pointerup', onUp);
      });
    }
  }

  async function openSpace(id: string): Promise<void> {
    const res = await host.api.get(`/api/spaces/${id}`) as { space: SpaceFull };
    current = res.space;
    try { localStorage.setItem('ca2-space', id); } catch { /* private mode */ }
    const picker = $<HTMLSelectElement>('[data-role="picker"]');
    if (picker) picker.value = id;
    render();
  }

  async function loadSpaces(selectId?: string): Promise<void> {
    const res = await host.api.get('/api/spaces') as { spaces: SpaceSummary[] };
    const picker = $<HTMLSelectElement>('[data-role="picker"]');
    if (picker) {
      picker.replaceChildren();
      for (const s of res.spaces) {
        const o = document.createElement('option');
        o.value = s.id; o.textContent = s.title;
        picker.appendChild(o);
      }
    }
    const target = selectId ?? current?.id ?? res.spaces[0]?.id;
    if (target) await openSpace(target);
  }

  return {
    mount(el: HTMLElement): void {
      root = el;
      $<HTMLSelectElement>('[data-role="picker"]')?.addEventListener('change', (e) => { void openSpace((e.target as HTMLSelectElement).value); });
      $<HTMLButtonElement>('[data-role="new-space"]')?.addEventListener('click', () => {
        const title = window.prompt('Name the new space:');
        if (!title) return;
        void (async () => {
          const res = await host.api.post('/api/spaces', { id: slug(title), title }) as { space: SpaceFull };
          await loadSpaces(res.space.id);
        })();
      });
      $<HTMLButtonElement>('[data-role="add-widget"]')?.addEventListener('click', () => {
        if (!current) return;
        const title = window.prompt('Widget title:');
        if (!title) return;
        const bodyText = window.prompt('Widget text:') ?? '';
        const space = current;
        void (async () => {
          const wid = slug(title);
          await host.api.post(`/api/spaces/${space.id}/widgets/${wid}`, { kind: 'yaml', content: `title: ${JSON.stringify(title)}\nbody: ${JSON.stringify(bodyText)}\n` });
          const fresh = (await host.api.get(`/api/spaces/${space.id}`) as { space: SpaceFull }).space;
          const r = resolved(fresh);
          const placement = findFirstFitWidgetPlacement({ existingWidgetPositions: r.positions, existingWidgetSizes: r.renderedSizes, widgetSize: 'medium' });
          const layout: Record<string, { position: string; size: string }> = {};
          for (const w of fresh.widgets) layout[w.id] = { position: positionToToken(w.id === wid ? placement : r.positions[w.id]), size: sizeToToken(w.id === wid ? 'medium' : r.renderedSizes[w.id]) };
          const res = await host.api.post(`/api/spaces/${space.id}/layout`, { layout }) as { space: SpaceFull };
          current = res.space;
          render();
        })();
      });
      void loadSpaces();
    },
    unmount(): void {
      for (const dispose of disposers) { try { dispose(); } catch { /* ignore */ } }
      disposers = [];
      root = null; current = null;
    },
  };
}

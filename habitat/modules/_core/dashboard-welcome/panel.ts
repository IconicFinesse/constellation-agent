import type { ModuleHostApi, ModuleStore } from 'ca:host';

// Dashboard Welcome (Phase 3 Step 5) — the real port of v1's module:
// "Start fast — launch one of the bundled demo spaces." The three
// example spaces ship inside this module as data (examples/, copied
// from v1 verbatim); installing one creates the space through the
// spaces API with v1's layout, its widgets as YAML cards.
//
// Honest staging, recorded in the module notes: v1's example widgets
// were inline JavaScript renderers running on v1 machinery. Their
// TypeScript ports are individual future work — an installed demo
// space carries each widget's card with its name and a note, in v1's
// exact layout, rather than pretending the renderers came along.

interface ExampleWidget { id: string; name: string }
interface Example {
  id: string; title: string; description: string; iconColor: string;
  order: string[]; sizes: Record<string, string>; positions: Record<string, string>;
  widgets: ExampleWidget[];
}

const HIDDEN_KEY = 'ca2-welcome-hidden';

export function createStore(host: ModuleHostApi): ModuleStore {
  let installing = '';

  async function install(example: Example, status: HTMLElement): Promise<void> {
    if (installing) return;
    installing = example.id;
    status.textContent = `Installing ${example.title}…`;
    try {
      const existing = await host.api.get('/api/spaces') as { spaces: { id: string }[] };
      if (!existing.spaces.some((s) => s.id === example.id)) {
        await host.api.post('/api/spaces', { id: example.id, title: example.title, color: example.iconColor });
        for (const w of example.widgets) {
          await host.api.post(`/api/spaces/${example.id}/widgets/${w.id}`, {
            kind: 'yaml',
            content: `title: ${JSON.stringify(w.name)}\nbody: ${JSON.stringify(`${w.name} — a v1 demo widget from ${example.title}. Its renderer was v1 machinery; the TypeScript port is future work.`)}\n`,
          });
        }
        const layout: Record<string, { position?: string; size?: string }> = {};
        for (const w of example.widgets) layout[w.id] = { position: example.positions[w.id], size: example.sizes[w.id] };
        await host.api.post(`/api/spaces/${example.id}/layout`, { layout });
        await host.api.post(`/api/spaces/${example.id}/order`, { order: example.order });
      }
      try { localStorage.setItem('ca2-space', example.id); } catch { /* private mode */ }
      host.navigate('_core', 'spaces');
    } catch (err) {
      status.textContent = `Install failed — ${err instanceof Error ? err.message : 'unknown error'}`;
    } finally {
      installing = '';
    }
  }

  return {
    mount(el: HTMLElement): void {
      let hidden = false;
      try { hidden = localStorage.getItem(HIDDEN_KEY) === '1'; } catch { /* private mode */ }
      if (hidden) { el.style.display = 'none'; return; }
      const body = el.querySelector('[data-role="body"]') as HTMLElement | null;
      if (!body) return;
      body.replaceChildren();
      const head = document.createElement('div');
      head.style.cssText = 'display:flex;align-items:flex-start;justify-content:space-between;gap:10px';
      const copy = document.createElement('div');
      const eyebrow = document.createElement('p');
      eyebrow.className = 'panel-line';
      eyebrow.textContent = 'Welcome';
      const h = document.createElement('h2');
      h.style.margin = '2px 0';
      h.textContent = 'Start fast';
      const sub = document.createElement('p');
      sub.className = 'panel-line';
      sub.textContent = 'Launch one of the bundled demo spaces.';
      copy.append(eyebrow, h, sub);
      const dismiss = document.createElement('button');
      dismiss.type = 'button';
      dismiss.textContent = '✕';
      dismiss.title = 'Hide welcome panel';
      dismiss.style.cssText = 'background:transparent;border:none;color:var(--ink-dim);cursor:pointer;font-size:14px';
      dismiss.addEventListener('click', () => {
        try { localStorage.setItem(HIDDEN_KEY, '1'); } catch { /* private mode */ }
        el.style.display = 'none';
      });
      head.append(copy, dismiss);
      const list = document.createElement('div');
      list.style.cssText = 'display:flex;flex-direction:column;gap:8px;margin-top:10px';
      const status = document.createElement('p');
      status.className = 'panel-line';
      body.append(head, list, status);
      void (async () => {
        try {
          const index = JSON.parse(await host.api.moduleFile('examples/index.json')) as Example[];
          for (const example of index) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.style.cssText = 'display:flex;align-items:center;gap:10px;background:var(--panel-2);border:1px solid var(--line);border-radius:10px;color:var(--ink);padding:10px 12px;cursor:pointer;text-align:left';
            const dot = document.createElement('span');
            dot.style.cssText = `width:10px;height:10px;border-radius:50%;background:${example.iconColor};flex:none`;
            const text = document.createElement('span');
            const t = document.createElement('strong');
            t.textContent = example.title;
            const d = document.createElement('span');
            d.className = 'panel-line';
            d.style.display = 'block';
            d.textContent = example.description;
            text.append(t, d);
            const arrow = document.createElement('span');
            arrow.textContent = '→';
            arrow.style.marginLeft = 'auto';
            btn.append(dot, text, arrow);
            btn.addEventListener('click', () => { void install(example, status); });
            list.appendChild(btn);
          }
        } catch {
          status.textContent = 'The bundled examples could not be read.';
        }
      })();
    },
  };
}

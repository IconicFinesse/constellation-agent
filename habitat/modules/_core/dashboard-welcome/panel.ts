import type { ModuleHostApi, ModuleStore } from 'ca:host';

// Dashboard Welcome — v1's module in its real form (Fidelity Step 4):
// the "Start fast" panel at the head of the dashboard, its examples as
// a pill grid with icon chips, a chrome dismiss button, and the hidden
// preference kept SERVER-SIDE in the profile record (v1 kept it in
// ~/config/dashboard.yaml) so it follows the admin across browsers.
// The restore control is this module's bar_start contribution
// (toggle.ts); the two halves stay in sync through the profile record
// plus a window event for the already-mounted case.
//
// The three example spaces ship inside this module as data (examples/,
// copied from v1 verbatim); installing one creates the space through
// the spaces API with v1's layout, its widgets as YAML cards. Honest
// staging, recorded in the module notes: v1's example widgets were
// inline JavaScript renderers running on v1 machinery; their
// TypeScript ports are individual future work.

interface ExampleWidget { id: string; name: string }
interface Example {
  id: string; title: string; description: string; icon: string; iconColor: string;
  order: string[]; sizes: Record<string, string>; positions: Record<string, string>;
  widgets: ExampleWidget[];
}

interface Profile { welcomeHidden?: boolean }

export const WELCOME_EVENT = 'ca2-welcome-changed';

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
      host.navigate('#/m/_core/spaces');
    } catch (err) {
      status.textContent = `Install failed — ${err instanceof Error ? err.message : 'unknown error'}`;
    } finally {
      installing = '';
    }
  }

  let onEvent: (() => void) | null = null;
  let disposed = false;

  return {
    unmount(): void {
      disposed = true;
      if (onEvent) window.removeEventListener(WELCOME_EVENT, onEvent);
      onEvent = null;
    },
    mount(el: HTMLElement): void {
      const body = el.querySelector('[data-role="body"]') as HTMLElement | null;
      if (!body) return;
      disposed = false;

      const render = async (): Promise<void> => {
        let hidden = false;
        try {
          const res = await host.api.get('/api/profile') as { profile: Profile };
          hidden = res.profile.welcomeHidden === true;
        } catch { /* unreachable profile reads as visible; the panel is the default state */ }
        if (disposed) return;
        if (hidden) { el.style.display = 'none'; body.replaceChildren(); return; }
        el.style.display = '';
        body.replaceChildren();

        const dismiss = document.createElement('button');
        dismiss.type = 'button';
        dismiss.className = 'welcome-dismiss';
        dismiss.title = 'Hide welcome panel';
        dismiss.setAttribute('aria-label', 'Hide welcome panel');
        const dismissIcon = document.createElement('x-icon');
        dismissIcon.textContent = 'close';
        dismiss.appendChild(dismissIcon);
        dismiss.addEventListener('click', () => {
          void (async () => {
            try { await host.api.post('/api/profile', { welcomeHidden: true }); } catch { /* the record is the source of truth; a failed write changes nothing */ }
            window.dispatchEvent(new CustomEvent(WELCOME_EVENT));
            await render();
          })();
        });

        const copy = document.createElement('div');
        copy.className = 'welcome-copy';
        const eyebrow = document.createElement('p');
        eyebrow.className = 'welcome-eyebrow';
        eyebrow.textContent = 'Welcome';
        const h = document.createElement('h2');
        h.className = 'welcome-title';
        h.textContent = 'Start fast';
        const sub = document.createElement('p');
        sub.className = 'welcome-sub';
        sub.textContent = 'Launch one of the bundled demo spaces.';
        copy.append(eyebrow, h, sub);

        const sectionTitle = document.createElement('p');
        sectionTitle.className = 'welcome-section-title';
        sectionTitle.textContent = 'Demo Spaces';

        const list = document.createElement('div');
        list.className = 'welcome-examples';
        const status = document.createElement('p');
        status.className = 'panel-line';

        body.append(dismiss, copy, sectionTitle, list, status);
        try {
          const index = JSON.parse(await host.api.moduleFile('examples/index.json')) as Example[];
          if (disposed) return;
          for (const example of index) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'welcome-example';
            btn.title = example.description;
            const chip = document.createElement('span');
            chip.className = 'welcome-example-icon';
            chip.style.setProperty('--welcome-example-icon-color', example.iconColor);
            const icon = document.createElement('x-icon');
            icon.textContent = example.icon || 'space_dashboard';
            chip.appendChild(icon);
            const label = document.createElement('span');
            label.className = 'welcome-example-label';
            label.textContent = example.title;
            const arrow = document.createElement('span');
            arrow.className = 'welcome-example-arrow';
            const arrowIcon = document.createElement('x-icon');
            arrowIcon.textContent = 'arrow_forward';
            arrow.appendChild(arrowIcon);
            btn.append(chip, label, arrow);
            btn.addEventListener('click', () => { void install(example, status); });
            list.appendChild(btn);
          }
        } catch {
          status.textContent = 'The bundled examples could not be read.';
        }
      };

      onEvent = (): void => { void render(); };
      window.addEventListener(WELCOME_EVENT, onEvent);
      void render();
    },
  };
}

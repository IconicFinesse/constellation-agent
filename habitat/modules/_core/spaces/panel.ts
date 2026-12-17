import type { ModuleHostApi, ModuleStore } from 'ca:host';

// Spaces dashboard panel: the launcher. Counts from the spaces index;
// clicking anywhere on the panel opens the canvas.

export function createStore(host: ModuleHostApi): ModuleStore {
  return {
    mount(el: HTMLElement): void {
      const line = el.querySelector('[data-role="line"]') as HTMLElement | null;
      el.style.cursor = 'pointer';
      el.addEventListener('click', () => host.navigate('_core', 'spaces'));
      void (async () => {
        try {
          const res = await host.api.get('/api/spaces') as { spaces: { title: string; widgetCount: number }[] };
          const widgets = res.spaces.reduce((sum, s) => sum + s.widgetCount, 0);
          if (line) line.textContent = res.spaces.length
            ? `${res.spaces.length} space${res.spaces.length === 1 ? '' : 's'} · ${widgets} widget${widgets === 1 ? '' : 's'} — ${res.spaces.map((s) => s.title).join(', ')}`
            : 'No spaces yet — create the first one.';
        } catch {
          if (line) line.textContent = 'Spaces unavailable.';
        }
      })();
    },
  };
}

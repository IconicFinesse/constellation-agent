import type { ModuleHostApi, ModuleStore } from 'ca:host';

// Time Travel dashboard panel: the latest change to the layer.

export function createStore(host: ModuleHostApi): ModuleStore {
  return {
    mount(el: HTMLElement): void {
      const line = el.querySelector('[data-role="line"]') as HTMLElement | null;
      el.style.cursor = 'pointer';
      el.addEventListener('click', () => host.navigate('#/m/_core/time-travel'));
      void (async () => {
        try {
          const res = await host.api.get('/api/versioning/log?limit=1') as { entries: { subject: string; ts: number }[] };
          const last = res.entries[0];
          if (line) line.textContent = last ? `Latest: ${last.subject} — ${new Date(last.ts).toLocaleString()}` : 'No commits yet.';
        } catch {
          if (line) line.textContent = 'History unavailable.';
        }
      })();
    },
  };
}

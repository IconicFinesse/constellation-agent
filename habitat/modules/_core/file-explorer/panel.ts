import type { ModuleHostApi, ModuleStore } from 'ca:host';

// Files dashboard tile: what's in the writable layer (L1), at a glance.

export function createStore(host: ModuleHostApi): ModuleStore {
  return {
    mount(el: HTMLElement): void {
      const line = el.querySelector('[data-role="line"]') as HTMLElement | null;
      el.style.cursor = 'pointer';
      el.addEventListener('click', () => host.navigate('#/m/_core/file-explorer'));
      void (async () => {
        try {
          const res = await host.api.get('/api/files?path=L1') as { entries: { name: string; dir: boolean }[] };
          const dirs = res.entries.filter((e) => e.dir && !e.name.startsWith('.')).map((e) => e.name);
          if (line) line.textContent = dirs.length ? dirs.join(' · ') : 'The layer is empty.';
        } catch {
          if (line) line.textContent = 'Files unavailable.';
        }
      })();
    },
  };
}

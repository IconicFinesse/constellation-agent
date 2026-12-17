import type { ModuleHostApi, ModuleStore } from 'ca:host';

// The dashboard's own store is deliberately thin: one line of live status
// from the record. Everything else on this surface is a panel contributed
// by another module into the dashboard-main seam.
export function createStore(host: ModuleHostApi): ModuleStore {
  return {
    async mount(el) {
      const line = el.querySelector('#dash-engine');
      try {
        const health = await host.api.get<{ image: string }>('/health');
        const modules = await host.api.modules();
        const loaded = modules.filter((m) => m.status === 'loaded').length;
        if (line) line.textContent = `${health.image} · ${loaded}/${modules.length} modules loaded`;
      } catch {
        if (line) line.textContent = 'Engine unreachable — the Admin module holds the diagnostics.';
      }
    },
  };
}

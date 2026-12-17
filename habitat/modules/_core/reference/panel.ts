import type { ModuleHostApi, ModuleStore } from 'ca:host';

// The reference module's dashboard panel: a one-line index summary,
// filled live through the brokered API — the smallest honest panel store.
export function createStore(host: ModuleHostApi): ModuleStore {
  return {
    async mount(el) {
      const line = el.querySelector('.ref-panel-line');
      try {
        const modules = await host.api.modules();
        const loaded = modules.filter((m) => m.status === 'loaded').length;
        if (line) line.textContent = `${modules.length} modules discovered · ${loaded} loaded · this panel is one module reporting on all of them.`;
      } catch {
        if (line) line.textContent = 'Index unreachable from here.';
      }
    },
  };
}

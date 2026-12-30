import type { ModuleHostApi, ModuleStore } from 'ca:host';

export function createStore(host: ModuleHostApi): ModuleStore {
  return {
    async mount(el) {
      const line = el.querySelector('#mm-line');
      if (!line) return;
      try {
        const modules = await host.api.modules();
        const me = modules.find((m) => m.id === host.moduleId);
        line.textContent = me
          ? `${me.id} is ${me.status}; ${modules.length} modules discovered; ${me.widgets.length} widget(s) declared.`
          : 'Module index did not list this module.';
      } catch (err) {
        line.textContent = `Brokered API failed: ${err instanceof Error ? err.message : 'unknown error'}`;
      }
    },
  };
}

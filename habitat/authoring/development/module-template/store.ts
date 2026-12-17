import type { ModuleHostApi, ModuleStore } from 'ca:host';

export function createStore(host: ModuleHostApi): ModuleStore {
  return {
    async mount(el) {
      const line = el.querySelector('#mm-line');
      if (line) line.textContent = `Store live for ${host.moduleId} — replace me with a real surface.`;
    },
  };
}

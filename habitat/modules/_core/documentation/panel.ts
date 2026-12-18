import type { ModuleHostApi, ModuleStore } from 'ca:host';

// Documentation dashboard panel.

export function createStore(host: ModuleHostApi): ModuleStore {
  return {
    mount(el: HTMLElement): void {
      const line = el.querySelector('[data-role="line"]') as HTMLElement | null;
      el.style.cursor = 'pointer';
      el.addEventListener('click', () => host.navigate('#/m/_core/documentation'));
      void (async () => {
        try {
          const index = JSON.parse(await host.api.moduleFile('docs/index.json')) as unknown[];
          if (line) line.textContent = `${index.length} documents — the module contract, spaces, the engine, and the safety model.`;
        } catch {
          if (line) line.textContent = 'Documentation unavailable.';
        }
      })();
    },
  };
}

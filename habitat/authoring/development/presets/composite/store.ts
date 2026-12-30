import type { ModuleHostApi, ModuleStore } from 'ca:host';

const NOTE_KEY = 'settings-note';

export function createStore(host: ModuleHostApi): ModuleStore {
  return {
    async mount(el) {
      const line = el.querySelector('#mm-line');
      const noteEl = el.querySelector('#mm-note');
      const pingsEl = el.querySelector('#mm-pings');
      const refresh = el.querySelector<HTMLButtonElement>('#mm-refresh');

      const loadNote = async (): Promise<void> => {
        if (!noteEl) return;
        try {
          const value = await host.storage.get<string>(NOTE_KEY);
          noteEl.textContent = typeof value === 'string' && value.trim()
            ? value
            : 'No shared note saved yet — open the Settings pane to save one.';
        } catch (err) {
          noteEl.textContent = `Could not read the shared note: ${err instanceof Error ? err.message : 'unknown error'}`;
        }
      };

      const loadPings = async (): Promise<void> => {
        if (!pingsEl) return;
        try {
          const read = await host.api.moduleStorage('pings');
          const content = 'file' in read ? read.file.content : undefined;
          pingsEl.textContent = content !== undefined
            ? `Ping counter (module storage door): ${content.trim() || '0'}`
            : 'Ping counter: none yet — call the my_module_ping tool.';
        } catch {
          pingsEl.textContent = 'Ping counter: none yet — call the my_module_ping tool.';
        }
      };

      const loadShared = async (): Promise<void> => {
        await Promise.all([loadNote(), loadPings()]);
      };

      refresh?.addEventListener('click', () => { void loadShared(); });
      try {
        const modules = await host.api.modules();
        const me = modules.find((m) => m.id === host.moduleId);
        if (line) {
          line.textContent = me
            ? `Index says: ${me.id} is ${me.status}, ${modules.length} modules discovered.`
            : 'Index did not list this module.';
        }
        await loadShared();
        await host.shell.publishContext('my-module', {
          summary: me ? `My Module app is open (${modules.length} modules discovered).` : 'My Module app is open.',
          actions: ['open', 'settings'],
        });
      } catch (err) {
        if (line) line.textContent = `Brokered API failed: ${err instanceof Error ? err.message : 'unknown error'}`;
      }
    },
    unmount() {
      host.shell.clearContext('my-module');
    },
  };
}

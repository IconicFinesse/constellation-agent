import type { ModuleHostApi, ModuleStore } from 'ca:host';

const NOTE_KEY = 'settings-note';

export function createStore(host: ModuleHostApi): ModuleStore {
  return {
    async mount(el) {
      const note = el.querySelector('#mm-note');
      const refresh = el.querySelector<HTMLButtonElement>('#mm-refresh');

      const load = async (): Promise<void> => {
        if (!note) return;
        try {
          const value = await host.storage.get<string>(NOTE_KEY);
          note.textContent = typeof value === 'string' && value.trim()
            ? `Shared note: ${value}`
            : 'No shared note saved yet — open Settings → Modules → My Module settings.';
        } catch (err) {
          note.textContent = `Could not read the shared note: ${err instanceof Error ? err.message : 'unknown error'}`;
        }
      };

      refresh?.addEventListener('click', () => { void load(); });
      await load();
    },
  };
}

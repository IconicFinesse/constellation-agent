import type { ModuleHostApi, ModuleStore } from 'ca:host';

const NOTE_KEY = 'settings-note';

export function createStore(host: ModuleHostApi): ModuleStore {
  let disposed = false;
  let saved = '';

  return {
    async mount(el: HTMLElement): Promise<void> {
      const input = el.querySelector<HTMLInputElement>('#mm-settings-note');
      const save = el.querySelector<HTMLButtonElement>('#mm-settings-save');
      const status = el.querySelector<HTMLElement>('#mm-settings-status');
      const pings = el.querySelector<HTMLElement>('#mm-settings-pings');
      if (!input || !save || !status) return;

      const sync = (): void => { save.disabled = input.value === saved; };
      const show = (value: string): void => {
        saved = value;
        input.value = value;
        input.disabled = false;
        sync();
      };

      input.addEventListener('input', sync);
      save.addEventListener('click', () => {
        save.disabled = true;
        status.textContent = 'Saving…';
        void host.storage.set(NOTE_KEY, input.value)
          .then(() => {
            if (disposed) return;
            saved = input.value;
            status.textContent = 'Saved. The app and widget read this same note.';
            sync();
          })
          .catch((err) => {
            if (disposed) return;
            status.textContent = `Save failed: ${err instanceof Error ? err.message : 'unknown error'}`;
            sync();
          });
      });

      try {
        const note = await host.storage.get<string>(NOTE_KEY);
        if (disposed) return;
        show(typeof note === 'string' ? note : '');
        status.textContent = 'Ready.';
      } catch (err) {
        if (disposed) return;
        input.disabled = false;
        status.textContent = `Could not load the saved note: ${err instanceof Error ? err.message : 'unknown error'}`;
      }

      if (pings) {
        try {
          const read = await host.api.moduleStorage('pings');
          if (disposed) return;
          const content = 'file' in read ? read.file.content : undefined;
          pings.textContent = content !== undefined
            ? `my_module_ping counter: ${content.trim() || '0'} — read through the module storage door.`
            : 'No my_module_ping counter yet — call the tool, then reopen Settings.';
        } catch {
          if (!disposed) pings.textContent = 'No my_module_ping counter yet — call the tool, then reopen Settings.';
        }
      }
    },
    unmount(): void { disposed = true; },
  };
}

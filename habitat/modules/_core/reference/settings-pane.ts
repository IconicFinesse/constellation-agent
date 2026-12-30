import type { ModuleHostApi, ModuleStore } from 'ca:host';

const NOTE_KEY = 'settings-note';

// Reference's contributed Settings pane. It deliberately uses the same
// contributor-scoped host API as its main view: kv storage (read/write)
// and the read-only server-storage door. If this works from inside
// Settings, both contract halves are proven at once.
export function createStore(host: ModuleHostApi): ModuleStore {
  let disposed = false;
  let saved = '';

  return {
    async mount(el: HTMLElement): Promise<void> {
      const input = el.querySelector<HTMLInputElement>('#reference-settings-note');
      const save = el.querySelector<HTMLButtonElement>('#reference-settings-save');
      const status = el.querySelector<HTMLElement>('#reference-settings-status');
      const pings = el.querySelector<HTMLElement>('#reference-settings-pings');
      if (!input || !save || !status) return;

      const say = (text: string, tone: 'success' | 'error' | '' = ''): void => {
        status.textContent = text;
        status.className = `reference-status${tone ? ` is-${tone}` : ''}`;
      };
      const syncButton = (): void => { save.disabled = input.value === saved; };
      const setSaved = (value: string): void => {
        saved = value;
        input.value = value;
        input.disabled = false;
        syncButton();
      };

      input.addEventListener('input', syncButton);
      save.addEventListener('click', () => {
        save.disabled = true;
        say('Saving…');
        void host.storage.set(NOTE_KEY, input.value)
          .then(() => {
            if (disposed) return;
            saved = input.value;
            say('Saved to Reference’s own module state.', 'success');
            syncButton();
          })
          .catch((err) => {
            if (disposed) return;
            say(`Save failed: ${err instanceof Error ? err.message : 'unknown error'}`, 'error');
            syncButton();
          });
      });

      try {
        const note = await host.storage.get<string>(NOTE_KEY);
        if (disposed) return;
        setSaved(typeof note === 'string' ? note : '');
        say('Ready.');
      } catch (err) {
        if (disposed) return;
        input.disabled = false;
        say(`Could not load the saved note: ${err instanceof Error ? err.message : 'unknown error'}`, 'error');
      }

      if (pings) {
        try {
          const read = await host.api.moduleStorage('pings');
          if (disposed) return;
          const content = 'file' in read ? read.file.content : undefined;
          pings.textContent = content !== undefined
            ? `reference_ping counter: ${content.trim() || '0'} — read through the module storage door.`
            : 'No reference_ping counter yet — call the tool, then reopen Settings.';
        } catch {
          if (!disposed) pings.textContent = 'No reference_ping counter yet — call the tool, then reopen Settings.';
        }
      }
    },
    unmount(): void { disposed = true; },
  };
}

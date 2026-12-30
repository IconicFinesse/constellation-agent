import type { ModuleHostApi, ModuleStore } from 'ca:host';

const NOTE_KEY = 'settings-note';

export function createStore(host: ModuleHostApi): ModuleStore {
  let live = false;
  let cleanup: (() => void) | null = null;
  return {
    async mount(el) {
      live = true;
      const line = el.querySelector('#ref-line');
      const noteEl = el.querySelector('#ref-note');
      const pingsEl = el.querySelector('#ref-pings');
      const refresh = el.querySelector<HTMLButtonElement>('#ref-refresh');

      const loadSharedNote = async (): Promise<void> => {
        if (!noteEl) return;
        try {
          const note = await host.storage.get<string>(NOTE_KEY);
          noteEl.textContent = typeof note === 'string' && note.trim()
            ? `Settings note: ${note}`
            : 'No Settings note saved yet — open Settings → Modules → Reference pane.';
        } catch (err) {
          noteEl.textContent = `Could not read the Settings note: ${err instanceof Error ? err.message : 'unknown error'}`;
        }
      };

      const readPings = async (): Promise<string | null> => {
        try {
          const read = await host.api.moduleStorage('pings');
          const content = 'file' in read ? read.file.content : undefined;
          if (content === undefined) return null;
          return content.trim() || '0';
        } catch {
          // No pings yet — the door answered with a 404-shaped refusal,
          // which is also the contract working.
          return null;
        }
      };

      const loadShared = async (): Promise<void> => {
        await loadSharedNote();
        const count = await readPings();
        if (pingsEl) {
          pingsEl.textContent = count !== null
            ? `reference_ping counter: ${count} — shared with the Settings pane and widget through the module storage door.`
            : 'reference_ping counter: none yet — call reference_ping.';
        }
      };

      const onRefresh = (): void => { void loadShared(); };
      refresh?.addEventListener('click', onRefresh);
      cleanup = () => { if (refresh) refresh.removeEventListener('click', onRefresh); };

      try {
        const modules = await host.api.modules();
        const me = modules.find((m) => m.id === host.moduleId);
        // The storage door (Phase 4 Step 6): this module's own
        // server-half storage, read back through the broker — the
        // pings counter the reference_ping tool maintains.
        const pings = await readPings();
        const storageLine = pings !== null
          ? ` Storage door: pings reads back "${pings}" — the counter the tool keeps, visible from the window.`
          : '';
        if (line) {
          line.textContent = me
            ? `Index says: ${me.id} is ${me.status}, ${modules.length} modules discovered. This store ran, the broker answered.${storageLine}`
            : 'Index did not list this module — that itself is the report.';
        }
        if (pingsEl) {
          pingsEl.textContent = pings !== null
            ? `reference_ping counter: ${pings} — shared with the Settings pane and widget through the module storage door.`
            : 'reference_ping counter: none yet — call reference_ping.';
        }
        await loadSharedNote();
        // Context-provider contract (OS Item 5): concise summary with the
        // module's own two permitted actions. The host supplies provenance;
        // unmount clears it so the context disappears with the provider.
        const ok = await host.shell.publishContext('reference', {
          summary: me ? `Reference app is open (worked example; ${modules.length} modules discovered).` : 'Reference app is open.',
          actions: ['open', 'settings'],
        });
        if (!live && ok) host.shell.clearContext('reference');
      } catch (err) {
        if (line) line.textContent = `Brokered API failed: ${err instanceof Error ? err.message : 'unknown error'}`;
      }
    },
    unmount() {
      live = false;
      cleanup?.();
      cleanup = null;
      host.shell.clearContext('reference');
    },
  };
}

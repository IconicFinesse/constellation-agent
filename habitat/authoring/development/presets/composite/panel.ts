import type { ModuleHostApi, ModuleStore } from 'ca:host';

const NOTE_KEY = 'settings-note';

// Widget panel store: host.widget.config label/note override the local
// heading/note, while the shared Settings KV note and the server tool's
// storage counter are read through the owner's brokered API.
export function createStore(host: ModuleHostApi): ModuleStore {
  return {
    async mount(el) {
      const cfg = host.widget?.config ?? {};
      const title = el.querySelector('.mm-panel-title');
      const note = el.querySelector('.mm-panel-note');
      if (title) title.textContent = typeof cfg.label === 'string' && cfg.label.trim() ? cfg.label : 'My Module';
      if (note) note.textContent = typeof cfg.note === 'string' && cfg.note.trim() ? cfg.note : 'A quick note from My Module.';

      const shared = el.querySelector('.mm-panel-shared-note');
      if (shared) {
        try {
          const value = await host.storage.get<string>(NOTE_KEY);
          shared.textContent = typeof value === 'string' && value.trim()
            ? `Shared Settings note: ${value}`
            : 'Shared Settings note: none saved yet.';
        } catch {
          shared.textContent = 'Shared Settings note: unavailable.';
        }
      }

      const pings = el.querySelector('.mm-panel-pings');
      if (pings) {
        try {
          const read = await host.api.moduleStorage('pings');
          const content = 'file' in read ? read.file.content : undefined;
          pings.textContent = content !== undefined
            ? `Ping counter: ${content.trim() || '0'}`
            : 'Ping counter: none yet.';
        } catch {
          pings.textContent = 'Ping counter: none yet.';
        }
      }

      const line = el.querySelector('.mm-panel-line');
      try {
        const modules = await host.api.modules();
        const loaded = modules.filter((m) => m.status === 'loaded').length;
        if (line) line.textContent = `${modules.length} modules discovered · ${loaded} loaded · instance ${host.widget?.instanceId ?? 'unknown'}.`;
      } catch {
        if (line) line.textContent = 'Module index unreachable from here.';
      }
    },
  };
}

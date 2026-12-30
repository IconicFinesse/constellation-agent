import type { ModuleHostApi, ModuleStore } from 'ca:host';

const NOTE_KEY = 'settings-note';

// The reference module's Desktop widget: per-instance label and note come
// from the instance config through host.widget, so two placements differ
// independently. The shared Settings KV note and the reference_ping
// counter sit alongside them, read through the owner's brokered API.
export function createStore(host: ModuleHostApi): ModuleStore {
  return {
    async mount(el) {
      const cfg = host.widget?.config ?? {};
      const title = el.querySelector('.ref-panel-title');
      const note = el.querySelector('.ref-panel-note');
      if (title) title.textContent = typeof cfg.label === 'string' && cfg.label.trim() ? cfg.label : 'Reference';
      if (note) note.textContent = typeof cfg.note === 'string' && cfg.note.trim() ? cfg.note : 'A quick reference shown on your Desktop.';

      const shared = el.querySelector('.ref-panel-shared-note');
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

      const pings = el.querySelector('.ref-panel-pings');
      if (pings) {
        try {
          const read = await host.api.moduleStorage('pings');
          const content = 'file' in read ? read.file.content : undefined;
          pings.textContent = content !== undefined
            ? `reference_ping counter: ${content.trim() || '0'}`
            : 'reference_ping counter: none yet';
        } catch {
          pings.textContent = 'reference_ping counter: none yet';
        }
      }

      const line = el.querySelector('.ref-panel-line');
      try {
        const modules = await host.api.modules();
        const loaded = modules.filter((m) => m.status === 'loaded').length;
        if (line) line.textContent = `${modules.length} modules discovered · ${loaded} loaded · instance ${host.widget?.instanceId ?? 'unknown'} · this widget is one module reporting on all of them.`;
      } catch {
        if (line) line.textContent = 'Index unreachable from here.';
      }
    },
  };
}

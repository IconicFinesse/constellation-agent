import type { ModuleHostApi, ModuleStore } from 'ca:host';

// The reference module's Desktop widget: per-instance label and note come
// from the instance config through host.widget, so two placements differ
// independently while the index summary stays live via the brokered API.
export function createStore(host: ModuleHostApi): ModuleStore {
  return {
    async mount(el) {
      const cfg = host.widget?.config ?? {};
      const title = el.querySelector('.ref-panel-title');
      const note = el.querySelector('.ref-panel-note');
      if (title) title.textContent = typeof cfg.label === 'string' && cfg.label.trim() ? cfg.label : 'Reference';
      if (note) note.textContent = typeof cfg.note === 'string' && cfg.note.trim() ? cfg.note : 'A quick reference shown on your Desktop.';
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

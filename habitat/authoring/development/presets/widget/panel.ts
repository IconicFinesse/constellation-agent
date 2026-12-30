import type { ModuleHostApi, ModuleStore } from 'ca:host';

// Desktop widget panel store: per-instance label and note come from
// host.widget.config, so two placements differ independently.
export function createStore(host: ModuleHostApi): ModuleStore {
  return {
    async mount(el) {
      const cfg = host.widget?.config ?? {};
      const title = el.querySelector('.mm-panel-title');
      const note = el.querySelector('.mm-panel-note');
      if (title) title.textContent = typeof cfg.label === 'string' && cfg.label.trim() ? cfg.label : 'My Module';
      if (note) note.textContent = typeof cfg.note === 'string' && cfg.note.trim() ? cfg.note : 'A quick note from My Module.';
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

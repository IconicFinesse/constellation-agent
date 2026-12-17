import type { ModuleHostApi, ModuleStore } from 'ca:host';

// The dashboard panel: the catalog's size and names, live from the
// core's skills index — the same catalog the agent sees each turn.
export function createStore(host: ModuleHostApi): ModuleStore {
  return {
    async mount(el) {
      const line = el.querySelector('[data-role="line"]');
      if (!line) return;
      try {
        const res = await host.api.get('/api/skills') as { skills: { id: string; error?: string }[] };
        const valid = (res.skills ?? []).filter((s) => !s.error);
        line.textContent = valid.length
          ? `${valid.length} skill${valid.length === 1 ? '' : 's'}: ${valid.map((s) => s.id).join(', ')}`
          : 'No skills yet.';
      } catch {
        line.textContent = 'Skills index unreadable from here.';
      }
    },
  };
}

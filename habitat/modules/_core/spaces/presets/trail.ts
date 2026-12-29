import { defineWidget } from 'ca:host';

// The trail widget: live data through the brokered API — the engine's
// recent record, refreshed every 15 seconds. (Carried by the spaces
// module as an empty-canvas preset; the same source seeds the starter
// space from the backend.)
export default defineWidget({
  title: 'Recent turns',
  mount(el, ctx) {
    const line = document.createElement('div');
    line.style.cssText = 'color:var(--color-text-secondary);font-size:13px';
    line.textContent = 'Loading the trail…';
    el.append(line);
    let live = true;
    const load = async () => {
      try {
        const res = await ctx.host.api.get('/api/trail?limit=5') as { records?: { outcome: string | null; model: string }[] };
        if (!live) return;
        const records = res.records ?? [];
        line.textContent = records.length
          ? records.map((r) => r.outcome ?? 'in flight').join(' · ')
          : 'No turns yet — say hello to the agent.';
      } catch {
        if (line) line.textContent = 'Trail unavailable.';
      }
    };
    void load();
    const timer = setInterval(load, 15000);
    return () => { live = false; clearInterval(timer); };
  },
});

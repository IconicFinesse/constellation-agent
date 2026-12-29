import type { ModuleHostApi, ModuleStore } from 'ca:host';
import { el, fetchHolds, holdCard } from './queue.js';

// The dashboard panel: the same queue, at glance size. It polls while
// mounted and decides holds in place — a hold answered here is answered
// everywhere, because there is only one queue.
export function createStore(host: ModuleHostApi): ModuleStore {
  let timer: ReturnType<typeof setInterval> | null = null;
  let root: HTMLElement | null = null;

  async function render(): Promise<void> {
    if (!root) return;
    const line = root.querySelector('.approvals-panel-line');
    const list = root.querySelector('.approvals-panel-list');
    if (!line || !list) return;
    const holds = await fetchHolds(host).catch(() => null);
    if (!root) return;
    if (holds === null) { line.textContent = 'Queue unreachable.'; return; }
    line.textContent = holds.length === 0 ? 'Nothing waiting.' : `${holds.length} call${holds.length === 1 ? '' : 's'} waiting on you.`;
    list.innerHTML = '';
    for (const h of holds) list.appendChild(holdCard(host, h, () => void render()));
  }

  return {
    mount(panelEl) {
      root = panelEl;
      void render();
      timer = setInterval(() => void render(), 2500);
    },
    unmount() {
      if (timer) clearInterval(timer);
      timer = null;
      root = null;
    },
  };
}

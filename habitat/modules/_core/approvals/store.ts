import type { ModuleHostApi, ModuleStore } from 'ca:host';
import { el, fetchHolds, holdCard } from './queue.js';

export function createStore(host: ModuleHostApi): ModuleStore {
  let timer: ReturnType<typeof setInterval> | null = null;
  let listEl: HTMLElement | null = null;

  async function render(): Promise<void> {
    if (!listEl) return;
    let holds = await fetchHolds(host).catch(() => null);
    if (!listEl) return;
    listEl.innerHTML = '';
    if (holds === null) { listEl.appendChild(el('p', 'admin-err', 'Could not read the queue.')); return; }
    if (!holds.length) { listEl.appendChild(el('p', 'note', 'Nothing is waiting on you.')); return; }
    for (const h of holds) listEl.appendChild(holdCard(host, h, () => void render()));
  }

  return {
    mount(stageEl) {
      listEl = stageEl.querySelector('#approvals-list');
      void render();
      timer = setInterval(() => void render(), 2500);
    },
    unmount() {
      if (timer) clearInterval(timer);
      timer = null;
      listEl = null;
    },
  };
}

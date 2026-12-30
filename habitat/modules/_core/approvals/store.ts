import type { ModuleHostApi, ModuleStore } from 'ca:host';
import { el, fetchHolds, holdCard } from './queue.js';

export function createStore(host: ModuleHostApi): ModuleStore {
  let timer: ReturnType<typeof setInterval> | null = null;
  let listEl: HTMLElement | null = null;
  let live = false;
  let unsub: (() => void) | null = null;

  async function publishContext(count: number | null): Promise<void> {
    const summary = count === null
      ? 'Approvals — the consent queue could not be read.'
      : count === 0
        ? 'Approvals — nothing is waiting on you.'
        : `Approvals — ${count} gated call${count === 1 ? '' : 's'} waiting for a decision.`;
    const ok = await host.shell.publishContext('approvals', { summary, actions: ['open', 'refresh'] });
    if (!live && ok) host.shell.clearContext('approvals');
  }

  async function render(): Promise<void> {
    if (!listEl) return;
    const holds = await fetchHolds(host).catch(() => null);
    if (!listEl) return;
    listEl.innerHTML = '';
    if (holds === null) {
      listEl.appendChild(el('p', 'admin-err', 'Could not read the queue.'));
      void publishContext(null);
      return;
    }
    if (!holds.length) {
      const empty = el('div', 'approvals-empty');
      empty.appendChild(el('x-icon', 'approvals-empty-icon', 'task_alt'));
      empty.appendChild(el('p', 'approvals-empty-title', 'Nothing is waiting on you.'));
      empty.appendChild(el('p', 'muted', 'When the agent reaches for a gated tool, the call parks here until you approve or deny it.'));
      listEl.appendChild(empty);
    } else {
      for (const h of holds) listEl.appendChild(holdCard(host, h, () => void render()));
    }
    void publishContext(holds.length);
  }

  return {
    mount(stageEl) {
      live = true;
      listEl = stageEl.querySelector('#approvals-list');
      stageEl.querySelector('[data-role="refresh"]')?.addEventListener('click', () => void render());
      unsub = host.events.on('approvals.refresh', () => { void render(); });
      void render();
      timer = setInterval(() => void render(), 2500);
    },
    unmount() {
      live = false;
      unsub?.();
      unsub = null;
      if (timer) clearInterval(timer);
      timer = null;
      listEl = null;
      host.shell.clearContext('approvals');
    },
  };
}

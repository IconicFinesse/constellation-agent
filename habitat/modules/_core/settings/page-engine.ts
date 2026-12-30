import type { ModuleHostApi, ModuleStore } from 'ca:host';
import { h, rows } from './settings-ui.js';

interface Health { image: string; phase: number; phaseLabel?: string; step: number }

export function createStore(host: ModuleHostApi): ModuleStore {
  let root: HTMLElement | null = null;
  let disposed = false;
  async function renderEngine(): Promise<void> {
    const el = root?.querySelector<HTMLElement>('[data-role="engine"]');
    if (!el) return;
    const health = await host.api.get('/health') as Health;
    if (disposed || !el.isConnected) return;
    rows(el, [
      ['Image', health.image],
      ['Phase', `${health.phaseLabel ?? health.phase} · step ${health.step}`],
    ]);
  }
  return {
    mount(el: HTMLElement): void { root = el; disposed = false; void renderEngine().catch((err) => {
      const target = el.querySelector<HTMLElement>('[data-role="engine"]');
      if (target) target.replaceChildren(h('p', 'settings-out is-error', `Could not load engine details: ${err instanceof Error ? err.message : 'request failed'}`));
    }); },
    unmount(): void { disposed = true; root = null; },
  };
}

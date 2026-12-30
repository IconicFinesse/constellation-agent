import type { ModuleHostApi, ModuleStore } from 'ca:host';
import { WELCOME_EVENT, WELCOME_TYPE, setWelcomeHidden } from './panel.js';

// The welcome restore toggle (Fidelity Step 4; layout-backed since
// the Dashboard Makeover): this module's contribution to the shell
// header's bar_start cluster, the counterpart of v1's
// topbar_secondary welcome toggle. It exists in the cluster only
// while the welcome tile is hidden in the dashboard layout (or
// absent from it); clicking restores the tile (layout first, then
// the event so an already-mounted dashboard re-renders, then the
// dashboard route).

interface WidgetPlacement { instance: string; type: string; span: number; hidden?: boolean; config?: Record<string, unknown> }
interface Shortcut { id: string; app: string; title?: string; pinned?: boolean }
interface LayoutResponse { ok: boolean; layout: { version: 2; widgets: WidgetPlacement[]; shortcuts: Shortcut[] } }

export function createStore(host: ModuleHostApi): ModuleStore {
  let btn: HTMLButtonElement | null = null;
  let disposed = false;

  const refresh = async (): Promise<void> => {
    if (!btn) return;
    let restorable = false;
    try {
      const res = await host.api.get('/api/dashboard/layout') as LayoutResponse;
      const t = res.layout.widgets.find((x) => x.type === WELCOME_TYPE);
      restorable = !t || t.hidden === true;
    } catch { /* unreachable layout: no toggle */ }
    if (!disposed && btn) btn.hidden = !restorable;
  };
  const onEvent = (): void => { void refresh(); };

  return {
    unmount(): void {
      disposed = true;
      window.removeEventListener(WELCOME_EVENT, onEvent);
      btn = null;
    },
    mount(el: HTMLElement): void {
      disposed = false;
      btn = (el instanceof HTMLButtonElement ? el : el.querySelector('button')) as HTMLButtonElement | null;
      if (!btn) return;
      btn.hidden = true;
      btn.addEventListener('click', () => {
        void (async () => {
          try { await setWelcomeHidden(host, false); } catch { /* layout is truth; a failed write changes nothing */ }
          window.dispatchEvent(new CustomEvent(WELCOME_EVENT));
          host.navigate('#/');
        })();
      });
      window.addEventListener(WELCOME_EVENT, onEvent);
      void refresh();
    },
  };
}

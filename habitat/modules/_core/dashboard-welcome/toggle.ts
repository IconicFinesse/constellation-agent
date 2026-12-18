import type { ModuleHostApi, ModuleStore } from 'ca:host';
import { WELCOME_EVENT } from './panel.js';

// The welcome restore toggle (Fidelity Step 4): this module's
// contribution to the shell header's bar_start cluster, the counterpart
// of v1's topbar_secondary welcome toggle. It exists in the cluster
// only while the welcome panel is hidden in the profile record;
// clicking restores the panel (record first, then the event so an
// already-mounted panel re-renders, then the dashboard route).

interface Profile { welcomeHidden?: boolean }

export function createStore(host: ModuleHostApi): ModuleStore {
  let btn: HTMLButtonElement | null = null;
  let disposed = false;

  const refresh = async (): Promise<void> => {
    if (!btn) return;
    let hidden = false;
    try {
      const res = await host.api.get('/api/profile') as { profile: Profile };
      hidden = res.profile.welcomeHidden === true;
    } catch { /* unreachable profile: no toggle */ }
    if (!disposed && btn) btn.hidden = !hidden;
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
          try { await host.api.post('/api/profile', { welcomeHidden: false }); } catch { /* record is truth; a failed write changes nothing */ }
          window.dispatchEvent(new CustomEvent(WELCOME_EVENT));
          host.navigate('#/');
        })();
      });
      window.addEventListener(WELCOME_EVENT, onEvent);
      void refresh();
    },
  };
}

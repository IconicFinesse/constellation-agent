import type { ModuleHostApi, ModuleStore } from 'ca:host';

// The top bar's behavior (0.82.0). The bar itself — structure and
// styling — is this module's fragment + stylesheet; what lives here
// is the live wiring: the holds badge (pending consent decisions,
// polled on the same 2500 ms cadence the shell used before the bar
// became a module) and the two buttons the fragment declares.
// Sign-out is the shell's one retained bar duty — the token and the
// sign-in screen live there — so Logout asks via a DOM event
// ('ca:sign-out') that the shell listens for.

interface HoldsResponse { holds: unknown[] }

export function createStore(host: ModuleHostApi): ModuleStore {
  let root: HTMLElement | null = null;
  let timer: number | null = null;
  let disposed = false;

  const poll = async (): Promise<void> => {
    if (!root) return;
    const btn = root.querySelector<HTMLElement>('.topbar-holds');
    const count = root.querySelector<HTMLElement>('.topbar-holds-count');
    if (!btn || !count) return;
    try {
      const res = await host.api.get<HoldsResponse>('/api/holds');
      if (disposed) return;
      const n = Array.isArray(res?.holds) ? res.holds.length : 0;
      count.textContent = String(n);
      btn.hidden = n === 0;
      btn.title = n === 1 ? '1 pending approval' : `${n} pending approvals`;
    } catch { /* signed out or offline — the badge just stays as it was */ }
  };

  return {
    mount(el: HTMLElement): void {
      root = el;
      const holdsBtn = el.querySelector<HTMLElement>('.topbar-holds');
      holdsBtn?.addEventListener('click', () => { location.hash = '#/m/_core/approvals'; });
      const logoutBtn = el.querySelector<HTMLElement>('.topbar-logout');
      logoutBtn?.addEventListener('click', () => {
        document.dispatchEvent(new CustomEvent('ca:sign-out'));
      });
      void poll();
      timer = window.setInterval(() => { void poll(); }, 2500);
    },
    unmount(): void {
      disposed = true;
      if (timer !== null) { window.clearInterval(timer); timer = null; }
      root = null;
    },
  };
}

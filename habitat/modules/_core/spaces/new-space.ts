import type { ModuleHostApi, ModuleStore } from 'ca:host';

// The header's New Space button (Fidelity Step 4): v1's topbar_primary
// contribution — "always-available", first in the header cluster. It
// uses the canvas's own create idiom (prompt → slug → spaces API),
// then opens the new space on the canvas.

function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'space';
}

export function createStore(host: ModuleHostApi): ModuleStore {
  return {
    mount(el: HTMLElement): void {
      const btn = el.querySelector('button') as HTMLButtonElement | null;
      if (!btn) return;
      btn.addEventListener('click', () => {
        const title = window.prompt('Name the new space:');
        if (!title) return;
        void (async () => {
          try {
            const res = await host.api.post('/api/spaces', { id: slug(title), title }) as { space: { id: string } };
            try { localStorage.setItem('ca2-space', res.space.id); } catch { /* private mode */ }
            host.navigate('#/m/_core/spaces');
          } catch (err) {
            host.toast(`Space not created — ${err instanceof Error ? err.message : 'unknown error'}`, 'error');
          }
        })();
      });
    },
  };
}

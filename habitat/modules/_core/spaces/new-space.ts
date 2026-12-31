import type { ModuleHostApi, ModuleStore } from 'ca:host';
import { openCreateSpaceDialog } from './space-dialog.js';

// The header's New Space button (Fidelity Step 4): v1's topbar_primary
// contribution — "always-available", first in the header cluster. Opens the
// shared in-app create dialog, then opens the new space on the canvas.

export function createStore(host: ModuleHostApi): ModuleStore {
  return {
    mount(el: HTMLElement): void {
      // The host mounts bar contributions on the <button> element itself, so
      // querySelector('button') alone misses it; accept either shape.
      const btn = (el.matches('button') ? el : el.querySelector('button')) as HTMLButtonElement | null;
      if (!btn) return;
      btn.addEventListener('click', () => {
        openCreateSpaceDialog(host, (space) => {
          try { localStorage.setItem('ca2-space', space.id); } catch { /* private mode */ }
          host.navigate(`#/m/_core/spaces?space=${space.id}`);
        });
      });
    },
  };
}

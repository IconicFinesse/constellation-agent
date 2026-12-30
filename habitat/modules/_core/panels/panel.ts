import type { ModuleHostApi, ModuleStore } from 'ca:host';

// The Panels row (Fidelity Step 4): v1's pill-chip launcher restored —
// one horizontally scrollable, centered row of compact chips, icon in
// the entry's color + label, description riding as the hover tooltip
// and never as a second line (v1's panels contract). v1 discovered
// its entries from ext/panels/*.yaml manifests on other modules; 2.0
// modules declare no panel manifests, so the entries live in this
// table and a chip renders only while its target module is loaded in
// the index — the row can never point at a dead surface.
//
// v1's live row carries ten chips: the five _core panel manifests
// (Agent, Files, Local LLM, Time Travel, User) plus the writable-layer
// modules' own manifests (Constellation Atlas, Memory Atlas,
// Starforge, Starlog) and Diagnostics. Nine map onto 2.0 modules
// (Agent → the agent character page, User → Settings, Diagnostics →
// Admin, whose Diagnostics tab is the turn log). Local LLM has no 2.0
// counterpart — 2.0 is API-only by the admin's standing rule — and is
// omitted deliberately, recorded in this module's notes.

interface PanelEntry {
  author: string; name: string; label: string;
  icon: string; color: string; description: string;
  /** Optional route suffix (e.g. a tab deep-link) appended to the
   *  module route. */
  suffix?: string;
}

const ENTRIES: PanelEntry[] = [
  { author: '_core', name: 'agent', label: 'Agent', icon: 'smart_toy', color: '#94bcff', description: 'Talk to the agent — the conversation, the citizen, and the active app context.' },
  { author: 'brauk', name: 'space-atlas', label: 'Constellation Atlas', icon: 'hub', color: '#59f0a8', description: 'A constellation map of every space you own.' },
  { author: '_core', name: 'admin', label: 'Diagnostics', icon: 'analytics', color: '#ffd08a', description: 'The engine turn log made legible — outcomes, stalls, holds and provider answers. (Admin → Diagnostics.)', suffix: '?tab=Diagnostics' },
  { author: '_core', name: 'file-explorer', label: 'Files', icon: 'folder_open', color: '#8bd7ff', description: 'Browse and edit app files.' },
  { author: 'brauk', name: 'memory-atlas', label: 'Memory Atlas', icon: 'psychology', color: '#79edd8', description: 'See and edit the plain-text memories your agent reads.' },
  { author: 'brauk', name: 'starforge', label: 'Starforge', icon: 'construction', color: '#ffb24d', description: 'A workshop of benches — one primed chat session per module project.' },
  { author: 'brauk', name: 'starlog', label: 'Starlog', icon: 'monitoring', color: '#59f0a8', description: "Your agent's model, memory load, and recent history at a glance." },
  { author: '_core', name: 'time-travel', label: 'Time Travel', icon: 'history', color: '#79edd8', description: 'Undo settings, spaces, and custom development changes.' },
  { author: '_core', name: 'settings', label: 'User', icon: 'manage_accounts', color: '#ffd08a', description: 'Update your full name and sign-in password.' },
];

function iconEl(name: string): HTMLElement {
  const i = document.createElement('x-icon');
  i.textContent = name;
  return i;
}

export function createStore(host: ModuleHostApi): ModuleStore {
  let disposed = false;
  return {
    unmount(): void { disposed = true; },
    mount(el: HTMLElement): void {
      const shell = el.querySelector('[data-role="shell"]') as HTMLElement | null;
      if (!shell) return;
      disposed = false;

      const render = async (): Promise<void> => {
        shell.replaceChildren();
        const loading = document.createElement('div');
        loading.className = 'dashboard-panels-launcher-empty';
        loading.append(iconEl('schedule'));
        const loadingText = document.createElement('p');
        loadingText.textContent = 'Loading panels…';
        loading.appendChild(loadingText);
        shell.appendChild(loading);

        let loaded: Set<string>;
        try {
          const modules = await host.api.modules();
          loaded = new Set(modules.filter((m) => m.status === 'loaded').map((m) => m.id));
        } catch {
          if (disposed) return;
          shell.replaceChildren();
          const errBox = document.createElement('div');
          errBox.className = 'dashboard-panels-launcher-empty is-error';
          errBox.append(iconEl('error'));
          const msg = document.createElement('p');
          msg.textContent = 'Panels could not be loaded.';
          const retry = document.createElement('button');
          retry.type = 'button';
          retry.className = 'secondary-button';
          retry.append(iconEl('refresh'), document.createTextNode(' Try Again'));
          retry.addEventListener('click', () => { void render(); });
          errBox.append(msg, retry);
          shell.appendChild(errBox);
          return;
        }
        if (disposed) return;
        const entries = ENTRIES.filter((e) => loaded.has(`${e.author}/${e.name}`));
        shell.replaceChildren();
        if (!entries.length) {
          const empty = document.createElement('div');
          empty.className = 'dashboard-panels-launcher-empty';
          const msg = document.createElement('p');
          msg.textContent = 'No panels are available for this account.';
          empty.appendChild(msg);
          shell.appendChild(empty);
          return;
        }
        const scroll = document.createElement('div');
        scroll.className = 'dashboard-panels-launcher-scroll';
        const row = document.createElement('div');
        row.className = 'dashboard-panels-launcher-row';
        for (const entry of entries) {
          const chip = document.createElement('a');
          chip.className = 'dashboard-panel-chip';
          chip.href = `#/m/${entry.author}/${entry.name}${entry.suffix ?? ''}`;
          chip.title = entry.description;
          chip.setAttribute('aria-label', entry.description);
          const iconWrap = document.createElement('span');
          iconWrap.className = 'dashboard-panel-chip-icon';
          iconWrap.style.setProperty('--dashboard-panel-chip-icon-color', entry.color);
          iconWrap.appendChild(iconEl(entry.icon));
          const label = document.createElement('span');
          label.textContent = entry.label;
          chip.append(iconWrap, label);
          row.appendChild(chip);
        }
        scroll.appendChild(row);
        shell.appendChild(scroll);
      };

      void render();
    },
  };
}

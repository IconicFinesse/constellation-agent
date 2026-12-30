import type { ModuleHostApi, ModuleStore } from 'ca:host';
import { button, field, h, statusLine, textInput } from './settings-ui.js';

interface Profile { displayName: string; handle: string; about: string }
type El = HTMLElement;

export function createStore(host: ModuleHostApi): ModuleStore {
  let root: El | null = null;
  let disposed = false;
  const $ = <T extends Element = HTMLElement>(sel: string): T | null => root?.querySelector(sel) as T | null;

  function renderIdentity(profile: Profile): void {
    const el = $<HTMLElement>('[data-role="identity"]');
    if (!el) return;
    el.replaceChildren();
    el.appendChild(h('span', 'settings-badge', 'Account'));
    el.appendChild(h('div', 'settings-big-name', profile.displayName || 'Unnamed'));
    el.appendChild(h('div', 'settings-handle', profile.handle ? `@${profile.handle}` : '@—'));
    el.appendChild(h('p', 'settings-summary', profile.about || 'Nothing written yet — the About field in the profile form lands here.'));
    for (const label of ['Groups', 'Managed Groups']) {
      el.appendChild(h('div', 'settings-chip-label', label));
      const chips = h('div', 'settings-chips');
      chips.appendChild(h('span', 'settings-chip is-none', 'None'));
      el.appendChild(chips);
    }
    el.appendChild(h('p', 'settings-note', 'This habitat has one account — yours. Groups belong to multi-user systems; the card keeps v1’s shape so the day that changes, the surface already knows how to show it.'));
  }

  async function renderProfile(): Promise<void> {
    const el = $<HTMLElement>('[data-role="profile"]');
    if (!el) return;
    const { profile } = await host.api.get('/api/profile') as { profile: Profile };
    if (disposed) return;
    renderIdentity(profile);
    el.replaceChildren();
    const name = textInput(profile.displayName);
    name.placeholder = 'Your display name';
    const handle = textInput(profile.handle);
    handle.placeholder = 'handle';
    const about = textInput(profile.about);
    about.placeholder = 'A line or two about you';
    const status = statusLine();
    const save = button('Save profile', () => {
      void host.api.post('/api/profile', { displayName: name.value, handle: handle.value, about: about.value })
        .then((r) => {
          const saved = (r as { profile: Profile }).profile;
          name.value = saved.displayName; handle.value = saved.handle; about.value = saved.about;
          renderIdentity(saved);
          status.say('Profile saved.', 'success');
          dirty();
        })
        .catch(() => status.say('Save failed.', 'error'));
    });
    save.disabled = true;
    const dirty = () => {
      save.disabled = !(name.value !== profile.displayName || handle.value !== profile.handle || about.value !== profile.about);
    };
    for (const i of [name, handle, about]) i.addEventListener('input', dirty);
    const reload = button('Reload', () => { void renderProfile(); });
    const btns = h('div', 'settings-btns');
    btns.append(reload, save);
    el.append(field('Display name', name), field('Handle', handle), field('About', about), btns, status.el);
  }

  return {
    mount(el: HTMLElement): void { root = el; disposed = false; void renderProfile().catch(() => {}); },
    unmount(): void { disposed = true; root = null; },
  };
}

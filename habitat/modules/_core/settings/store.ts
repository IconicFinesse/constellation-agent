import type { ModuleHostApi, ModuleStore } from 'ca:host';

// Settings (Phase 3 Step 7): the settings home — Profile (the L2
// profile record), Provider (status, key entry, test call — moved
// from admin, same core endpoints), Engine (read-only facts). The
// key is write-only here as everywhere: typed into the field, posted
// to the core, never read back.

interface Profile { displayName: string; about: string }
interface ProviderInfo { configured: boolean; host: string; model: string }
interface Health { image: string; phase: number; phaseLabel?: string; step: number }

export function createStore(host: ModuleHostApi): ModuleStore {
  let root: HTMLElement | null = null;
  const $ = <T extends Element = HTMLElement>(sel: string): T | null => root?.querySelector(sel) as T | null;

  function field(label: string, input: HTMLElement): HTMLElement {
    const wrap = document.createElement('label');
    wrap.className = 'settings-field';
    wrap.append(document.createTextNode(label), input);
    return wrap;
  }
  function textInput(value: string, type = 'text'): HTMLInputElement {
    const i = document.createElement('input');
    i.className = 'settings-input';
    i.type = type;
    i.value = value;
    return i;
  }
  function button(label: string, onClick: () => void): HTMLButtonElement {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'settings-btn';
    b.textContent = label;
    b.addEventListener('click', onClick);
    return b;
  }
  function rows(el: HTMLElement, pairs: [string, string][]): void {
    el.replaceChildren();
    for (const [k, v] of pairs) {
      const row = document.createElement('div');
      row.className = 'settings-row';
      const ks = document.createElement('span'); ks.className = 'k'; ks.textContent = k;
      const vs = document.createElement('span'); vs.textContent = v;
      row.append(ks, vs);
      el.appendChild(row);
    }
  }

  async function renderProfile(): Promise<void> {
    const el = $<HTMLElement>('[data-role="profile"]');
    if (!el) return;
    const { profile } = await host.api.get('/api/profile') as { profile: Profile };
    el.replaceChildren();
    const name = textInput(profile.displayName);
    name.placeholder = 'Your display name';
    const about = textInput(profile.about);
    about.placeholder = 'A line or two about you';
    const out = document.createElement('p');
    out.className = 'settings-out';
    el.append(
      field('Display name', name),
      field('About', about),
      button('Save profile', () => {
        void host.api.post('/api/profile', { displayName: name.value, about: about.value })
          .then(() => { out.textContent = 'Profile saved.'; })
          .catch(() => { out.textContent = 'Save failed.'; });
      }),
      out,
    );
  }

  async function renderProvider(): Promise<void> {
    const el = $<HTMLElement>('[data-role="provider"]');
    if (!el) return;
    const info = await host.api.get('/api/admin/provider') as ProviderInfo;
    el.replaceChildren();
    const facts = document.createElement('div');
    rows(facts, [
      ['Model', info.model],
      ['Provider host', info.host],
      ['Key', info.configured ? 'stored' : 'not set'],
    ]);
    const key = textInput('', 'password');
    key.placeholder = 'New provider key';
    key.autocomplete = 'off';
    const out = document.createElement('p');
    out.className = 'settings-out';
    el.append(
      facts,
      field('Replace provider key', key),
      button('Save key', () => {
        if (!key.value) { out.textContent = 'Enter a key first.'; return; }
        void host.api.post('/api/admin/provider-key', { apiKey: key.value })
          .then(() => { key.value = ''; out.textContent = 'Key saved.'; void renderProvider(); })
          .catch(() => { out.textContent = 'Key save failed.'; });
      }),
      button('Test call', () => {
        out.textContent = 'Calling…';
        void host.api.post('/api/test/call', { prompt: 'Reply with the single word: ready' })
          .then((r) => {
            const res = r as { content: string; facts: { httpStatus: number; ttftMs: number | null; generationMs: number | null } };
            out.textContent = `HTTP ${res.facts.httpStatus} · TTFT ${res.facts.ttftMs ?? '—'}ms · gen ${res.facts.generationMs ?? '—'}ms · “${res.content.slice(0, 60)}”`;
          })
          .catch((e) => { out.textContent = `Test call failed — ${e instanceof Error ? e.message : 'unknown'}`; });
      }),
      out,
    );
    const note = document.createElement('p');
    note.className = 'settings-note';
    note.textContent = 'The key is write-only: it goes to the core’s service corner and is never shown again.';
    el.appendChild(note);
  }

  async function renderEngine(): Promise<void> {
    const el = $<HTMLElement>('[data-role="engine"]');
    if (!el) return;
    const health = await host.api.get('/health') as Health;
    rows(el, [
      ['Image', health.image],
      ['Phase', `${health.phaseLabel ?? health.phase} · step ${health.step}`],
    ]);
  }

  return {
    mount(el: HTMLElement): void {
      root = el;
      void renderProfile();
      void renderProvider();
      void renderEngine();
    },
    unmount(): void { root = null; },
  };
}

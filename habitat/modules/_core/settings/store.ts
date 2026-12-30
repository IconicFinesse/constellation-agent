import type { ModuleHostApi, ModuleStore } from 'ca:host';

// Settings (Phase 3 Step 7; Fidelity Step 8): v1's user page restored
// in the module frame — the sticky identity card beside the forms,
// the Password card (change rotates every session out), the Provider
// card with endpoint + model editable at last, and v1's form
// behavior: dirty-gated saves, reload, toned status lines. The key
// stays write-only: typed, posted, never read back.

interface Profile { displayName: string; handle: string; about: string }
interface ProviderInfo { configured: boolean; host: string; model: string; providerUrl: string; vision: boolean; contextWindow: number }
interface Health { image: string; phase: number; phaseLabel?: string; step: number }
interface IdentityFile { kind: 'soul' | 'user'; name: string; content: string; chars: number; truncated: boolean; error?: string }
interface IdentityResponse { files: { soul: IdentityFile; user: IdentityFile }; maxChars: number }

type El = HTMLElement;

export function createStore(host: ModuleHostApi): ModuleStore {
  let root: El | null = null;
  let disposed = false;
  const paneMounts: { unmount(): void }[] = [];
  const $ = <T extends Element = HTMLElement>(sel: string): T | null => root?.querySelector(sel) as T | null;

  function h(tag: string, cls: string, text?: string): El {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }
  function field(label: string, input: El): El {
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
  function statusLine(): { el: El; say: (text: string, tone?: 'success' | 'error') => void } {
    const el = h('p', 'settings-out');
    return {
      el,
      say: (text, tone) => {
        el.textContent = text;
        el.className = `settings-out${tone ? ` is-${tone}` : ''}`;
      },
    };
  }
  function rows(el: El, pairs: [string, string][]): void {
    el.replaceChildren();
    for (const [k, v] of pairs) {
      const row = h('div', 'settings-row');
      row.append(h('span', 'k', k), h('span', '', v));
      el.appendChild(row);
    }
  }

  // The identity card: v1's sticky summary — badge, big name, handle,
  // summary, and the group chips (a single-user habitat has no
  // groups; v1's own dashed "None" empty state says so).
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
    const note = h('p', 'settings-note', 'This habitat has one account — yours. Groups belong to multi-user systems; the card keeps v1’s shape so the day that changes, the surface already knows how to show it.');
    el.appendChild(note);
  }

  async function renderProfile(): Promise<void> {
    const el = $<HTMLElement>('[data-role="profile"]');
    if (!el) return;
    const { profile } = await host.api.get('/api/profile') as { profile: Profile };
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

  async function renderIdentityDocument(kind: 'soul' | 'user'): Promise<void> {
    const el = $<HTMLElement>(`[data-role="identity-${kind}"]`);
    if (!el) return;
    let data: IdentityResponse;
    try {
      data = await host.api.get('/api/identity') as IdentityResponse;
    } catch (err) {
      el.replaceChildren(h('p', 'settings-out is-error', `Could not load identity: ${err instanceof Error ? err.message : 'request failed'}`));
      return;
    }
    const doc = data.files[kind];
    let saved = doc.content;
    el.replaceChildren();
    const description = kind === 'soul'
      ? 'Who CA is — character, judgment, boundaries, and how it works with Brauk. This joins the stable system identity; saves apply from the next turn and change the prefix digest.'
      : 'Who Brauk is — durable preferences and context. This is transient reference information before memory; saves apply from the next turn without changing the stable prefix.';
    el.appendChild(h('p', 'settings-note', description));
    const textarea = document.createElement('textarea');
    textarea.className = 'settings-textarea';
    textarea.rows = 14;
    textarea.spellcheck = false;
    textarea.value = saved;
    textarea.setAttribute('aria-label', kind === 'soul' ? 'Agent soul Markdown' : 'About Brauk Markdown');
    const meta = h('div', 'settings-meta');
    const meaning = h('span', '', kind === 'soul' ? 'Stable prefix · soul.md' : 'Transient context · user.md');
    const count = h('span', 'settings-count');
    meta.append(meaning, count);
    const status = statusLine();
    const save = button('Save identity', () => {
      status.say('Saving…');
      save.disabled = true;
      void host.api.post(`/api/identity/${kind}`, { content: textarea.value })
        .then((r) => {
          const next = (r as { file: IdentityFile }).file;
          saved = next.content;
          textarea.value = saved;
          status.say('Saved — applies from the next turn.', 'success');
          dirty();
        })
        .catch((err) => {
          status.say(err instanceof Error ? err.message : 'Save failed.', 'error');
          dirty();
        });
    });
    const dirty = () => {
      const over = textarea.value.length > data.maxChars;
      count.textContent = `${textarea.value.length.toLocaleString('en-US')} / ${data.maxChars.toLocaleString('en-US')} characters`;
      count.className = `settings-count${over ? ' is-over' : ''}`;
      save.disabled = over || textarea.value === saved;
    };
    textarea.addEventListener('input', dirty);
    const reload = button('Reload', () => { void renderIdentityDocument(kind); });
    const btns = h('div', 'settings-btns');
    btns.append(reload, save);
    el.append(textarea, meta, btns, status.el);
    dirty();
    if (doc.error) status.say(`The stored file could not be read: ${doc.error}`, 'error');
  }

  function renderPassword(): void {
    const el = $<HTMLElement>('[data-role="password"]');
    if (!el) return;
    el.replaceChildren();
    const current = textInput('', 'password');
    current.placeholder = 'Current password';
    current.autocomplete = 'current-password';
    const next = textInput('', 'password');
    next.placeholder = 'New password (8+ characters)';
    next.autocomplete = 'new-password';
    const confirm = textInput('', 'password');
    confirm.placeholder = 'Confirm new password';
    confirm.autocomplete = 'new-password';
    const mismatch = h('p', 'settings-mismatch', 'New password and confirmation must match.');
    mismatch.hidden = true;
    const status = statusLine();
    const change = button('Change Password', () => {
      change.disabled = true;
      void host.api.post('/api/auth/change-password', { currentPassword: current.value, newPassword: next.value })
        .then(() => {
          status.say('Password changed. Signing you out everywhere — sign in with the new password.', 'success');
          setTimeout(() => location.reload(), 1400);
        })
        .catch((err) => {
          status.say(err instanceof Error ? err.message : 'Change failed.', 'error');
          change.disabled = false;
        });
    });
    change.disabled = true;
    const validate = () => {
      const bad = confirm.value.length > 0 && next.value !== confirm.value;
      mismatch.hidden = !bad;
      change.disabled = !(current.value && next.value.length >= 8 && next.value === confirm.value);
    };
    for (const i of [current, next, confirm]) i.addEventListener('input', validate);
    const clear = button('Clear', () => {
      current.value = ''; next.value = ''; confirm.value = '';
      mismatch.hidden = true;
      change.disabled = true;
      status.say('');
    });
    const note = h('p', 'settings-note', 'Changing your password will sign you out everywhere, including this browser.');
    const btns = h('div', 'settings-btns');
    btns.append(clear, change);
    el.append(field('Current password', current), field('New password', next), field('Confirm new password', confirm), mismatch, note, btns, status.el);
  }

  async function renderProvider(): Promise<void> {
    const el = $<HTMLElement>('[data-role="provider"]');
    if (!el) return;
    const info = await host.api.get('/api/admin/provider') as ProviderInfo;
    el.replaceChildren();
    const facts = document.createElement('div');
    rows(facts, [
      ['Provider host', info.host],
      ['Key', info.configured ? 'stored' : 'not set'],
    ]);
    const url = textInput(info.providerUrl);
    url.placeholder = 'https://provider.example/v1/chat/completions';
    url.spellcheck = false;
    const model = textInput(info.model);
    model.placeholder = 'Model name';
    model.spellcheck = false;
    const vision = document.createElement('input');
    vision.type = 'checkbox';
    vision.checked = info.vision === true;
    const windowInput = textInput(String(info.contextWindow ?? ''));
    windowInput.placeholder = 'Context window (tokens)';
    windowInput.spellcheck = false;
    windowInput.inputMode = 'numeric';
    const status = statusLine();
    const saveConfig = button('Save provider settings', () => {
      const win = Number(windowInput.value);
      if (!Number.isInteger(win) || win < 0 || win > 10_000_000) { status.say('Context window must be a whole number of tokens (0 disables compaction).', 'error'); return; }
      void host.api.post('/api/admin/provider-config', { providerUrl: url.value, model: model.value, vision: vision.checked, contextWindow: win })
        .then(() => { status.say('Provider settings saved — they apply from the next turn.', 'success'); void renderProvider(); })
        .catch((err) => status.say(err instanceof Error ? err.message : 'Save failed.', 'error'));
    });
    saveConfig.disabled = true;
    const dirty = () => { saveConfig.disabled = !(url.value !== info.providerUrl || model.value !== info.model || vision.checked !== (info.vision === true) || windowInput.value !== String(info.contextWindow ?? '')); };
    url.addEventListener('input', dirty);
    model.addEventListener('input', dirty);
    vision.addEventListener('change', dirty);
    windowInput.addEventListener('input', dirty);
    const key = textInput('', 'password');
    key.placeholder = 'New provider key';
    key.autocomplete = 'off';
    const saveKey = button('Save key', () => {
      if (!key.value) { status.say('Enter a key first.', 'error'); return; }
      void host.api.post('/api/admin/provider-key', { apiKey: key.value })
        .then(() => { key.value = ''; status.say('Key saved.', 'success'); void renderProvider(); })
        .catch(() => status.say('Key save failed.', 'error'));
    });
    const test = button('Test call', () => {
      status.say('Calling…');
      void host.api.post('/api/test/call', { prompt: 'Reply with the single word: ready' })
        .then((r) => {
          const res = r as { content: string; facts: { httpStatus: number; ttftMs: number | null; generationMs: number | null } };
          status.say(`HTTP ${res.facts.httpStatus} · TTFT ${res.facts.ttftMs ?? '—'}ms · gen ${res.facts.generationMs ?? '—'}ms · “${res.content.slice(0, 60)}”`, res.facts.httpStatus === 200 ? 'success' : 'error');
        })
        .catch((e) => status.say(`Test call failed — ${e instanceof Error ? e.message : 'unknown'}`, 'error'));
    });
    const note = h('p', 'settings-note', 'The key is write-only: it goes to the core’s service corner and is never shown again. Endpoint and model edits layer over the base config as a service-corner override. Turn vision on only with a model that accepts images — with it on, image attachments are shown to the model directly and the view_image tool works. The context window is the model’s true token limit: compaction keeps long sessions inside it (the stored history is never rewritten). 0 turns compaction off.');
    const btns = h('div', 'settings-btns');
    btns.append(saveConfig, saveKey, test);
    el.append(facts, field('Endpoint URL', url), field('Model', model), field('Model supports images (vision)', vision), field('Context window (tokens)', windowInput), field('Replace provider key', key), btns, note, status.el);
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

  // Module contributions (0.108.0): Settings owns the frame and headers;
  // each declared pane is mounted by the host with the CONTRIBUTOR's own
  // compiled store and brokered API. A failing pane is isolated to its
  // own section — one bad module never blanks Settings.
  async function renderModuleSettings(): Promise<void> {
    const el = $<HTMLElement>('[data-role="module-settings"]');
    if (!el) return;
    let modules: Awaited<ReturnType<typeof host.api.modules>>;
    try {
      modules = await host.api.modules();
    } catch (err) {
      if (!disposed) el.replaceChildren(h('p', 'settings-out is-error', `Could not list module settings: ${err instanceof Error ? err.message : 'request failed'}`));
      return;
    }
    if (disposed) return;
    const contributions = modules
      .filter((m) => m.status === 'loaded' && m.shell?.settings?.length)
      .flatMap((m) => (m.shell?.settings ?? []).map((pane) => ({ module: m, pane })));
    contributions.sort((a, b) =>
      a.pane.order - b.pane.order
      || a.module.title.localeCompare(b.module.title, undefined, { sensitivity: 'base' })
      || a.pane.title.localeCompare(b.pane.title, undefined, { sensitivity: 'base' }));
    el.replaceChildren();
    if (!contributions.length) {
      el.appendChild(h('p', 'settings-note', 'No modules have added a Settings pane yet.'));
      return;
    }
    for (const { module: mod, pane } of contributions) {
      if (disposed || !root) return;
      const section = h('section', 'settings-module-pane');
      section.dataset.settingsOwner = mod.id;
      section.dataset.settingsPane = pane.id;
      const head = h('div', 'settings-module-head');
      const icon = document.createElement('x-icon');
      icon.className = 'settings-module-icon';
      icon.textContent = pane.icon || mod.icon || 'extension';
      const heading = document.createElement('div');
      heading.className = 'settings-module-heading';
      const title = h('h4', 'settings-module-title', pane.title);
      const owner = h('span', 'settings-module-owner', mod.title);
      title.appendChild(owner);
      heading.appendChild(title);
      if (pane.description) heading.appendChild(h('p', 'settings-module-desc', pane.description));
      head.append(icon, heading);
      const body = h('div', 'settings-module-body');
      section.append(head, body);
      el.appendChild(section);
      let mount: Awaited<ReturnType<typeof host.shell.mountSettingsPane>>;
      try {
        mount = await host.shell.mountSettingsPane(body, mod.id, pane.id);
      } catch (err) {
        mount = { mounted: false, error: err instanceof Error ? err.message : 'mount failed', unmount() {} };
      }
      if (disposed) { mount.unmount(); return; }
      paneMounts.push(mount);
      if (!mount.mounted) {
        body.replaceChildren(h('p', 'settings-out is-error', `This pane could not be mounted: ${mount.error ?? 'unknown error'}`));
      }
    }
  }

  return {
    mount(el: HTMLElement): void {
      root = el;
      disposed = false;
      void renderProfile();
      void renderIdentityDocument('soul');
      void renderIdentityDocument('user');
      renderPassword();
      void renderProvider();
      void renderEngine();
      void renderModuleSettings();
    },
    unmount(): void {
      disposed = true;
      while (paneMounts.length) {
        try { paneMounts.pop()?.unmount(); } catch { /* pane isolation */ }
      }
      root = null;
    },
  };
}

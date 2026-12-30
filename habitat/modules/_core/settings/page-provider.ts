import type { ModuleHostApi, ModuleStore } from 'ca:host';
import { button, field, h, rows, statusLine, textInput } from './settings-ui.js';

interface ProviderInfo { configured: boolean; host: string; model: string; providerUrl: string; vision: boolean; contextWindow: number }

export function createStore(host: ModuleHostApi): ModuleStore {
  let root: HTMLElement | null = null;
  let disposed = false;
  async function renderProvider(): Promise<void> {
    const el = root?.querySelector<HTMLElement>('[data-role="provider"]');
    if (!el) return;
    const info = await host.api.get('/api/admin/provider') as ProviderInfo;
    if (disposed || !el.isConnected) return;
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
  return {
    mount(el: HTMLElement): void { root = el; disposed = false; void renderProvider().catch((err) => {
      const target = el.querySelector<HTMLElement>('[data-role="provider"]');
      if (target) target.replaceChildren(h('p', 'settings-out is-error', `Could not load provider settings: ${err instanceof Error ? err.message : 'request failed'}`));
    }); },
    unmount(): void { disposed = true; root = null; },
  };
}

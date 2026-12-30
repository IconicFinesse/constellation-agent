import type { ModuleHostApi, ModuleStore } from 'ca:host';
import { button, h, statusLine } from './settings-ui.js';

interface IdentityFile { kind: 'soul' | 'user'; name: string; content: string; chars: number; truncated: boolean; error?: string }
interface IdentityResponse { files: { soul: IdentityFile; user: IdentityFile }; maxChars: number }

function identityStore(host: ModuleHostApi, kind: 'soul' | 'user'): ModuleStore {
  let root: HTMLElement | null = null;
  let disposed = false;
  async function render(): Promise<void> {
    const el = root?.querySelector<HTMLElement>(`[data-role="identity-${kind}"]`);
    if (!el) return;
    let data: IdentityResponse;
    try {
      data = await host.api.get('/api/identity') as IdentityResponse;
    } catch (err) {
      el.replaceChildren(h('p', 'settings-out is-error', `Could not load identity: ${err instanceof Error ? err.message : 'request failed'}`));
      return;
    }
    if (disposed || !el.isConnected) return;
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
    const reload = button('Reload', () => { void render(); });
    const btns = h('div', 'settings-btns');
    btns.append(reload, save);
    el.append(textarea, meta, btns, status.el);
    dirty();
    if (doc.error) status.say(`The stored file could not be read: ${doc.error}`, 'error');
  }
  return {
    mount(el: HTMLElement): void { root = el; disposed = false; void render(); },
    unmount(): void { disposed = true; root = null; },
  };
}

export function createStore(host: ModuleHostApi): ModuleStore { return identityStore(host, 'user'); }

import type { ModuleHostApi, ModuleStore } from 'ca:host';
import { button, field, h, statusLine, textInput } from './settings-ui.js';

export function createStore(host: ModuleHostApi): ModuleStore {
  let root: HTMLElement | null = null;
  function render(): void {
    const el = root?.querySelector<HTMLElement>('[data-role="password"]');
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
  return {
    mount(el: HTMLElement): void { root = el; render(); },
    unmount(): void { root = null; },
  };
}

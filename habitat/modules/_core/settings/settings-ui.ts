// Shared form helpers for core Settings page stores (0.109.0). Each page
// store is mounted by the Settings host with its own brokered API; these
// helpers only build DOM and status lines.

export type El = HTMLElement;

export function h(tag: string, cls: string, text?: string): El {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export function field(label: string, input: El): El {
  const wrap = document.createElement('label');
  wrap.className = 'settings-field';
  wrap.append(document.createTextNode(label), input);
  return wrap;
}

export function textInput(value: string, type = 'text'): HTMLInputElement {
  const i = document.createElement('input');
  i.className = 'settings-input';
  i.type = type;
  i.value = value;
  return i;
}

export function button(label: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'settings-btn';
  b.textContent = label;
  b.addEventListener('click', onClick);
  return b;
}

export function statusLine(): { el: El; say: (text: string, tone?: 'success' | 'error') => void } {
  const el = h('p', 'settings-out');
  return {
    el,
    say: (text, tone) => {
      el.textContent = text;
      el.className = `settings-out${tone ? ` is-${tone}` : ''}`;
    },
  };
}

export function rows(el: El, pairs: [string, string][]): void {
  el.replaceChildren();
  for (const [k, v] of pairs) {
    const row = h('div', 'settings-row');
    row.append(h('span', 'k', k), h('span', '', v));
    el.appendChild(row);
  }
}

export interface PageStore { mount(el: HTMLElement): void; unmount(): void }

export function pageRoot<T extends Element = HTMLElement>(root: HTMLElement | null, sel: string): T | null {
  return root?.querySelector(sel) as T | null;
}

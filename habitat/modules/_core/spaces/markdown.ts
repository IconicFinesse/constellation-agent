// Markdown rendering for YAML widget bodies (Fidelity Step 5).
// The same discipline as the agent module's markdown.ts, ported from
// v1's framework helper: escape BEFORE the parser, restore AFTER — the
// parser never sees a raw angle bracket, so raw HTML has no path into
// the DOM. Private-use sentinels park literal text through the swap.
import { marked } from 'marked';

const LT = '';
const GT = '';
const LT_HOLD = '';
const GT_HOLD = '';

export function renderMarkdown(text: string): HTMLElement {
  const parked = text.replaceAll(LT, LT_HOLD).replaceAll(GT, GT_HOLD);
  const swapped = parked.replaceAll('<', LT).replaceAll('>', GT);
  let html = marked.parse(swapped) as string;
  html = html.replaceAll(LT, '&lt;').replaceAll(GT, '&gt;').replaceAll(LT_HOLD, LT).replaceAll(GT_HOLD, GT);
  const root = document.createElement('div');
  root.className = 'widget-markdown';
  root.innerHTML = html;
  for (const a of root.querySelectorAll('a')) {
    const href = a.getAttribute('href') ?? '';
    if (!/^(https?:|mailto:|#)/i.test(href)) a.removeAttribute('href');
  }
  for (const img of root.querySelectorAll('img')) img.remove();
  for (const table of root.querySelectorAll('table')) {
    const wrap = document.createElement('div');
    wrap.className = 'widget-markdown-table-wrap';
    table.replaceWith(wrap);
    wrap.appendChild(table);
  }
  return root;
}

// THE markdown renderer (0.78.0): one host-owned copy, served to every
// module through host.markdown.render — the per-module markdown.ts
// copies (agent, documentation, skills, spaces) are retired. v1's
// discipline, ported from _core/framework's markdown helper: escape
// BEFORE the parser, restore AFTER — the parser never sees a raw angle
// bracket, so raw HTML has no path into the DOM. The swap uses private-use
// sentinels so text that literally contains them survives the round trip.
// The variant only names the CSS family: 'message' for prose surfaces
// (chat, docs, skills), 'widget' for YAML widget bodies — the two
// historical copies differed in class names and comments only.
import { marked } from 'marked';

const LT = '';
const GT = '';
const LT_HOLD = '';
const GT_HOLD = '';

export function renderMarkdown(text: string, variant: 'message' | 'widget' = 'message'): HTMLElement {
  const parked = text.replaceAll(LT, LT_HOLD).replaceAll(GT, GT_HOLD);
  const swapped = parked.replaceAll('<', LT).replaceAll('>', GT);
  let html = marked.parse(swapped) as string;
  html = html.replaceAll(LT, '&lt;').replaceAll(GT, '&gt;').replaceAll(LT_HOLD, LT).replaceAll(GT_HOLD, GT);
  const root = document.createElement('div');
  root.className = variant === 'widget' ? 'widget-markdown' : 'message-markdown';
  root.innerHTML = html;
  // Unsafe link/image targets never survive (v1's rule): only http(s),
  // mailto, and same-page anchors may stay linked.
  for (const a of root.querySelectorAll('a')) {
    const href = a.getAttribute('href') ?? '';
    if (!/^(https?:|mailto:|#)/i.test(href)) a.removeAttribute('href');
  }
  for (const img of root.querySelectorAll('img')) img.remove();
  // Tables scroll inside a wrapper instead of widening the thread.
  for (const table of root.querySelectorAll('table')) {
    const wrap = document.createElement('div');
    wrap.className = variant === 'widget' ? 'widget-markdown-table-wrap' : 'message-markdown-table-wrap';
    table.replaceWith(wrap);
    wrap.appendChild(table);
  }
  return root;
}

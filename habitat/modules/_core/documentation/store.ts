import type { ModuleHostApi, ModuleStore } from 'ca:host';

// Documentation (Phase 3 Step 7): the module's own docs tree, read
// through the module-file door and rendered by a small safe markdown
// renderer (escape first, then inline markup — document text can
// never become live markup).

interface DocEntry { path: string; title: string; group: string }

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function inline(s: string): string {
  return esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>');
}

export function renderMarkdown(md: string): string {
  const out: string[] = [];
  let inCode = false;
  let codeBuf: string[] = [];
  let listOpen = false;
  const closeList = () => { if (listOpen) { out.push('</ul>'); listOpen = false; } };
  for (const line of md.split('\n')) {
    if (line.startsWith('```')) {
      if (inCode) { out.push(`<pre class="docs-code">${esc(codeBuf.join('\n'))}</pre>`); codeBuf = []; inCode = false; }
      else { closeList(); inCode = true; }
      continue;
    }
    if (inCode) { codeBuf.push(line); continue; }
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    if (h) { closeList(); out.push(`<h${h[1].length} class="docs-h">${inline(h[2])}</h${h[1].length}>`); continue; }
    if (/^\s*-\s+/.test(line)) {
      if (!listOpen) { out.push('<ul class="docs-list">'); listOpen = true; }
      out.push(`<li>${inline(line.replace(/^\s*-\s+/, ''))}</li>`);
      continue;
    }
    if (/^\s*\d+\.\s+/.test(line)) {
      if (!listOpen) { out.push('<ul class="docs-list">'); listOpen = true; }
      out.push(`<li>${inline(line.replace(/^\s*\d+\.\s+/, ''))}</li>`);
      continue;
    }
    closeList();
    if (line.trim()) out.push(`<p>${inline(line)}</p>`);
  }
  closeList();
  if (inCode) out.push(`<pre class="docs-code">${esc(codeBuf.join('\n'))}</pre>`);
  return out.join('\n');
}

export function createStore(host: ModuleHostApi): ModuleStore {
  let root: HTMLElement | null = null;
  const $ = <T extends Element = HTMLElement>(sel: string): T | null => root?.querySelector(sel) as T | null;

  async function openDoc(entry: DocEntry): Promise<void> {
    const body = $<HTMLElement>('[data-role="body"]');
    if (!body) return;
    body.innerHTML = '<p class="docs-note">Loading…</p>';
    try {
      const text = await host.api.moduleFile(entry.path);
      body.innerHTML = renderMarkdown(text);
    } catch {
      body.innerHTML = '<p class="docs-note">This document could not be read.</p>';
    }
  }

  return {
    mount(el: HTMLElement): void {
      root = el;
      void (async () => {
        const tree = $<HTMLElement>('[data-role="tree"]');
        if (!tree) return;
        try {
          const index = JSON.parse(await host.api.moduleFile('docs/index.json')) as DocEntry[];
          const groups = new Map<string, DocEntry[]>();
          for (const d of index) {
            const list = groups.get(d.group) ?? [];
            list.push(d);
            groups.set(d.group, list);
          }
          for (const [group, docs] of groups) {
            const h = document.createElement('div');
            h.className = 'docs-group';
            h.textContent = group;
            tree.appendChild(h);
            for (const d of docs) {
              const b = document.createElement('button');
              b.type = 'button';
              b.className = 'docs-link';
              b.textContent = d.title;
              b.addEventListener('click', () => { void openDoc(d); });
              tree.appendChild(b);
            }
          }
          if (index[0]) void openDoc(index[0]);
        } catch {
          tree.textContent = 'The documentation index could not be read.';
        }
      })();
    },
    unmount(): void { root = null; },
  };
}

import type { ModuleHostApi, ModuleStore } from 'ca:host';

// Documentation (Phase 3 Step 7; Fidelity Step 8): the module's own
// docs tree, read through the module-file door and rendered with the
// shared marked-backed renderer (the sentinel discipline — document
// text can never become live markup). Step 8 restored full markdown
// (links, tables, blockquotes, h4–h6) and the index's description
// lines; cross-document links open in the reader instead of leaving
// the page.

interface DocEntry { path: string; title: string; group: string; description?: string }

export function createStore(host: ModuleHostApi): ModuleStore {
  let root: HTMLElement | null = null;
  let index: DocEntry[] = [];
  let current: DocEntry | null = null;
  let live = false;
  const $ = <T extends Element = HTMLElement>(sel: string): T | null => root?.querySelector(sel) as T | null;

  async function publishContext(): Promise<void> {
    const summary = current
      ? `Documentation — reading “${current.title}” (${current.group}); ${index.length} documents in the library.`
      : `Documentation — ${index.length} documents in the library.`;
    const ok = await host.shell.publishContext('documentation', { summary, actions: ['open'] });
    if (!live && ok) host.shell.clearContext('documentation');
  }

  async function openDoc(entry: DocEntry): Promise<void> {
    const body = $<HTMLElement>('[data-role="body"]');
    if (!body) return;
    body.innerHTML = '<p class="docs-note">Loading…</p>';
    try {
      const text = await host.api.moduleFile(entry.path);
      const rendered = host.markdown.render(text);
      rendered.classList.add('docs-rendered');
      // Cross-document links stay in the reader.
      for (const a of rendered.querySelectorAll('a')) {
        const href = a.getAttribute('href') ?? '';
        const m = /(docs\/[a-z0-9-]+\.md)$/i.exec(href);
        if (m) {
          const target = index.find((d) => d.path === m[1]);
          if (target) {
            a.removeAttribute('href');
            a.classList.add('docs-xlink');
            a.addEventListener('click', () => void openDoc(target));
          } else {
            a.removeAttribute('href');
          }
        }
      }
      body.replaceChildren(rendered);
      current = entry;
      for (const link of root?.querySelectorAll<HTMLElement>('.docs-link') ?? []) {
        const active = link.dataset.docPath === entry.path;
        link.classList.toggle('is-active', active);
        if (active) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
      }
      void publishContext();
    } catch {
      body.innerHTML = '<p class="docs-note">This document could not be read.</p>';
    }
  }

  return {
    mount(el: HTMLElement): void {
      root = el;
      live = true;
      void (async () => {
        const tree = $<HTMLElement>('[data-role="tree"]');
        if (!tree) return;
        try {
          index = JSON.parse(await host.api.moduleFile('docs/index.json')) as DocEntry[];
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
              b.dataset.docPath = d.path;
              const title = document.createElement('span');
              title.className = 'docs-link-title';
              title.textContent = d.title;
              b.appendChild(title);
              if (d.description) {
                const desc = document.createElement('span');
                desc.className = 'docs-link-desc';
                desc.textContent = d.description;
                b.appendChild(desc);
              }
              b.addEventListener('click', () => { void openDoc(d); });
              tree.appendChild(b);
            }
          }
          if (index[0]) void openDoc(index[0]);
          else void publishContext();
        } catch {
          tree.textContent = 'The documentation index could not be read.';
        }
      })();
    },
    unmount(): void {
      live = false;
      root = null;
      current = null;
      host.shell.clearContext('documentation');
    },
  };
}

import type { ModuleHostApi, ModuleStore } from 'ca:host';

// The file explorer (Phase 3 Step 5): a read-only browser over the
// writable layer, through the core's confined file surface. v1's
// explorer was a full file manager; in 2.0 writes belong to the
// agent's gated tools, so this module reads — every path it shows is
// a path the backend confined to the layer.

interface FileEntry { name: string; dir: boolean; size: number }
interface Listing { path: string; entries: FileEntry[] }
interface FileContent { path: string; content?: string; size: number; truncated?: boolean; binary?: boolean }

function fmtSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function createStore(host: ModuleHostApi): ModuleStore {
  let root: HTMLElement | null = null;
  let currentPath = '';

  const $ = <T extends Element = HTMLElement>(sel: string): T | null => root?.querySelector(sel) as T | null;

  function renderCrumbs(): void {
    const nav = $<HTMLElement>('[data-role="crumbs"]');
    if (!nav) return;
    nav.replaceChildren();
    const parts = currentPath ? currentPath.split('/') : [];
    const mk = (label: string, path: string) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'files-crumb';
      b.textContent = label;
      b.addEventListener('click', () => { void open(path); });
      return b;
    };
    nav.appendChild(mk('⌂ layer root', ''));
    parts.forEach((part, i) => {
      const sep = document.createElement('span');
      sep.className = 'files-sep';
      sep.textContent = '/';
      nav.append(sep, mk(part, parts.slice(0, i + 1).join('/')));
    });
  }

  async function open(dirPath: string): Promise<void> {
    const list = $<HTMLElement>('[data-role="list"]');
    const preview = $<HTMLElement>('[data-role="preview"]');
    if (!list) return;
    currentPath = dirPath;
    renderCrumbs();
    const res = await host.api.get(`/api/files?path=${encodeURIComponent(dirPath)}`) as Listing;
    list.replaceChildren();
    for (const entry of res.entries) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'files-row';
      const name = document.createElement('span');
      name.className = 'files-name';
      name.textContent = entry.dir ? `🗀 ${entry.name}` : `🗎 ${entry.name}`;
      const size = document.createElement('span');
      size.className = 'files-size';
      size.textContent = entry.dir ? '' : fmtSize(entry.size);
      row.append(name, size);
      const childPath = dirPath ? `${dirPath}/${entry.name}` : entry.name;
      row.addEventListener('click', () => {
        if (entry.dir) { void open(childPath); return; }
        void (async () => {
          if (!preview) return;
          preview.textContent = 'Loading…';
          const file = await host.api.get(`/api/files/read?path=${encodeURIComponent(childPath)}`) as FileContent;
          preview.textContent = file.binary
            ? `${file.path} — binary file (${fmtSize(file.size)}), not previewed.`
            : (file.content ?? '') + (file.truncated ? '\n\n… [truncated at 200 KB]' : '');
        })();
      });
      list.appendChild(row);
    }
    if (!res.entries.length) {
      const empty = document.createElement('div');
      empty.className = 'files-empty';
      empty.textContent = 'Empty directory.';
      list.appendChild(empty);
    }
  }

  return {
    mount(el: HTMLElement): void {
      root = el;
      void open('');
    },
    unmount(): void { root = null; currentPath = ''; },
  };
}

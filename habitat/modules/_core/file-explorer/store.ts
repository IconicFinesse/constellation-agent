import type { ModuleHostApi, ModuleStore } from 'ca:host';

// The file explorer (Fidelity Step 7, D-F-1): v1's full file manager
// restored over the core's confined file surface — browse, select,
// create, edit, rename, copy, move, delete, download (folders as ZIP).
// Confinement lives in the backend (backend/src/files.ts); this module
// renders what the surface returns and sends mutations back through
// it. File contents render via textContent only.
//
// Three layers: paths are display paths — '' is the virtual root, L2 is
// the private writable home (the manager's default), L1 is editable
// product source (single-file save/delete route through validation;
// structural operations stay in the private layer), and L0 is the
// read-only CA runtime, browsable but never written.

interface FileEntry { name: string; dir: boolean; size: number }
interface Listing { path: string; entries: FileEntry[] }
interface FileContent { path: string; content?: string; size: number; truncated?: boolean; binary?: boolean; tooBig?: boolean }

type El = HTMLElement;

function h(tag: string, cls: string, text?: string): El {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
function icon(name: string): El {
  const e = document.createElement('x-icon');
  e.textContent = name;
  return e;
}
function fmtSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}
function iconFor(e: FileEntry): string {
  if (e.dir) return 'folder';
  const ext = e.name.includes('.') ? e.name.split('.').pop()!.toLowerCase() : '';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico'].includes(ext)) return 'image';
  if (['ts', 'js', 'mjs', 'json', 'css', 'html', 'py', 'sh'].includes(ext)) return 'code';
  if (['md', 'txt', 'yaml', 'yml'].includes(ext)) return 'description';
  if (['zip', 'gz', 'tgz'].includes(ext)) return 'archive';
  return 'draft';
}
function join(dir: string, name: string): string { return dir ? `${dir}/${name}` : name; }
function parentOf(p: string): string { const i = p.lastIndexOf('/'); return i >= 0 ? p.slice(0, i) : ''; }
function inL0(p: string): boolean { return p === 'L0' || p.startsWith('L0/'); }
function inL1(p: string): boolean { return p === 'L1' || p.startsWith('L1/'); }
function inL2(p: string): boolean { return p === 'L2' || p.startsWith('L2/'); }
function displayPath(p: string): string { return p === '' ? '/' : `${p}/`; }
function folderFromHash(): string | null {
  const m = /^#\/m\/_core\/file-explorer(?:\?(.*))?$/.exec(location.hash);
  if (!m) return null;
  const params = new URLSearchParams(m[1] ?? '');
  if (!params.has('path')) return null;
  return (params.get('path') ?? '').replace(/^\/+|\/+$/g, '');
}
function folderHash(dir: string): string {
  return `#/m/_core/file-explorer?path=${encodeURIComponent(dir)}`;
}

interface Clipboard { mode: 'copy' | 'cut'; paths: string[] }

export function createStore(host: ModuleHostApi): ModuleStore {
  let root: El | null = null;
  let listEl: El | null = null;
  let previewEl: El | null = null;
  let pathInput: HTMLInputElement | null = null;
  let clipBar: El | null = null;
  let selBar: El | null = null;
  let noticeEl: El | null = null;
  let dialogBack: El | null = null;
  let live = false;
  let unsubs: Array<() => void> = [];

  let cwd = 'L2';
  let entries: FileEntry[] = [];
  let selected = new Set<string>();
  let clipboard: Clipboard | null = null;
  let activeName = '';
  const scrollMemory = new Map<string, number>();

  function syncFolderHash(dir: string, mode: 'push' | 'replace' | 'none'): void {
    if (mode === 'none') return;
    const want = folderHash(dir);
    if (location.hash === want) return;
    try {
      if (mode === 'push') history.pushState(null, '', want);
      else history.replaceState(null, '', want);
    } catch { /* history unavailable */ }
  }

  function notice(text: string, tone: 'info' | 'error' = 'info'): void {
    if (!noticeEl) return;
    noticeEl.textContent = text;
    noticeEl.className = `files-notice ${tone}`;
    noticeEl.hidden = !text;
  }

  async function publishContext(): Promise<void> {
    const count = entries.length;
    const summary = `Files — ${displayPath(cwd)} (${count} item${count === 1 ? '' : 's'}).`;
    const ok = await host.shell.publishContext('files', { summary, actions: ['open', 'refresh', 'up'] });
    if (!live && ok) host.shell.clearContext('files');
  }

  async function open(dir: string, keepScroll = false, sync: 'push' | 'replace' | 'none' = 'push'): Promise<void> {
    if (listEl && !keepScroll) scrollMemory.set(cwd, listEl.scrollTop);
    cwd = dir;
    selected = new Set();
    activeName = '';
    if (pathInput) pathInput.value = displayPath(dir);
    syncFolderHash(dir, sync);
    if (listEl) {
      listEl.innerHTML = '';
      const loading = h('div', 'files-state');
      loading.append(h('div', 'files-state-tile', ''), h('p', 'files-state-title', 'Loading folder…'), h('p', 'muted', dir === '' ? 'Reading the layers.' : inL0(dir) ? 'Reading the CA runtime.' : inL1(dir) ? 'Reading editable product source.' : 'Reading the private layer.'));
      loading.querySelector('.files-state-tile')!.appendChild(icon('folder_open'));
      listEl.appendChild(loading);
    }
    try {
      const listing = await host.api.get<Listing>(`/api/files?path=${encodeURIComponent(dir)}`);
      // v1's presentation rule: dot-directories (.git, .module-cache)
      // are the layer's machinery, not the user's files — hidden here;
      // dot-files (.gitignore) stay visible, as in v1's listing.
      entries = listing.entries.filter((e) => !(e.dir && e.name.startsWith('.')));
      paint();
      if (listEl) listEl.scrollTop = scrollMemory.get(dir) ?? 0;
    } catch (err) {
      entries = [];
      if (listEl) {
        listEl.innerHTML = '';
        const box = h('div', 'files-state');
        box.append(h('div', 'files-state-tile warn', ''), h('p', 'files-state-title', 'This folder could not be read.'), h('p', 'muted', err instanceof Error ? err.message : 'unknown error'));
        box.querySelector('.files-state-tile')!.appendChild(icon('warning'));
        listEl.appendChild(box);
      }
    }
    paintBars();
    paintChrome();
    void publishContext();
  }

  // Create affordances exist only inside private L2.
  let newFileBtn: El | null = null;
  let newFolderBtn: El | null = null;
  function paintChrome(): void {
    const canCreate = inL2(cwd);
    if (newFileBtn) (newFileBtn as HTMLElement).hidden = !canCreate;
    if (newFolderBtn) (newFolderBtn as HTMLElement).hidden = !canCreate;
  }

  function paint(): void {
    if (!listEl) return;
    listEl.innerHTML = '';
    if (!entries.length) {
      const box = h('div', 'files-state');
      box.append(h('div', 'files-state-tile big', ''), h('p', 'files-state-title', 'This folder is empty.'), h('p', 'muted', 'No readable files or subfolders were returned for the current path.'));
      box.querySelector('.files-state-tile')!.appendChild(icon('folder_open'));
      listEl.appendChild(box);
      return;
    }
    for (const e of entries) listEl.appendChild(rowFor(e));
  }

  function rowFor(e: FileEntry): El {
    const row = h('div', `files-row${selected.has(e.name) ? ' checked' : ''}${activeName === e.name ? ' active' : ''}`);
    row.dataset.name = e.name;
    row.setAttribute('role', 'option');
    row.title = e.dir ? 'Double-click to open folder' : 'Double-click to open';
    const atRoot = cwd === '';
    const check = h('button', 'files-check', '') as HTMLButtonElement;
    check.appendChild(icon(selected.has(e.name) ? 'check_box' : 'check_box_outline_blank'));
    check.title = 'Select';
    check.setAttribute('aria-label', `Select ${e.name}`);
    check.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (selected.has(e.name)) selected.delete(e.name); else selected.add(e.name);
      paint(); paintBars();
    });
    const tile = h('span', 'files-tile');
    tile.appendChild(icon(iconFor(e)));
    const texts = h('span', 'files-texts');
    // v1's subline: the entry's full display path (folders with a
    // trailing slash), never the bare name repeated.
    texts.append(h('span', 'files-name', e.name), h('span', 'files-sub', e.dir ? `${join(cwd, e.name)}/` : `${join(cwd, e.name)} · ${fmtSize(e.size)}`));
    const menuBtn = h('button', 'files-menu-btn', '') as HTMLButtonElement;
    menuBtn.appendChild(icon('more_vert'));
    menuBtn.title = 'Actions';
    menuBtn.setAttribute('aria-label', `Actions for ${e.name}`);
    menuBtn.addEventListener('click', (ev) => { ev.stopPropagation(); openMenu(e, menuBtn); });
    // At the virtual root the rows ARE the layers: no selection, no
    // per-layer actions — just navigation into them.
    if (atRoot) row.append(tile, texts);
    else row.append(check, tile, texts, menuBtn);
    row.addEventListener('click', () => {
      activeName = e.name;
      paint();
    });
    row.addEventListener('dblclick', () => { void activate(e); });
    return row;
  }

  async function activate(e: FileEntry): Promise<void> {
    if (e.dir) { await open(join(cwd, e.name)); return; }
    // v1's form: a file opens in the modal editor (the read-only side
    // preview pane was a 2.0 Step 5/7 layout, retired for parity).
    await openEditor(join(cwd, e.name));
  }

  async function preview(rel: string): Promise<void> {
    if (!previewEl) return;
    previewEl.textContent = 'Loading…';
    try {
      const file = await host.api.get<FileContent>(`/api/files/read?path=${encodeURIComponent(rel)}`);
      if (file.binary) { previewEl.textContent = `${rel}\n\nBinary file — ${fmtSize(file.size)}. Download it to inspect it.`; return; }
      previewEl.textContent = (file.content ?? '') + (file.truncated ? '\n\n[preview truncated at 200 KB — Edit opens up to 1 MB]' : '');
    } catch {
      previewEl.textContent = 'Could not read that file.';
    }
  }

  // ---- menus ---------------------------------------------------------
  let openMenuEl: El | null = null;
  function closeMenu(): void { openMenuEl?.remove(); openMenuEl = null; }
  function openMenu(e: FileEntry, anchor: El): void {
    closeMenu();
    const rel = join(cwd, e.name);
    const menu = h('div', 'files-menu');
    const item = (label: string, ic: string, run: () => void) => {
      const b = h('button', 'files-menu-item') as HTMLButtonElement;
      b.append(icon(ic), h('span', '', label));
      b.addEventListener('click', () => { closeMenu(); run(); });
      menu.appendChild(b);
    };
    item('Open', 'open_in_new', () => void activate(e));
    if (cwd === '') { anchor.parentElement?.appendChild(menu); openMenuEl = menu; setTimeout(() => document.addEventListener('click', closeMenu, { once: true }), 0); return; }
    if (!e.dir) item(inL0(rel) ? 'View' : 'Edit', 'edit', () => void openEditor(rel));
    if (inL2(rel)) item('Rename', 'drive_file_rename_outline', () => openRename(e));
    item('Copy', 'content_copy', () => { clipboard = { mode: 'copy', paths: [rel] }; paintBars(); });
    if (inL2(rel)) item('Cut', 'content_cut', () => { clipboard = { mode: 'cut', paths: [rel] }; paintBars(); });
    item('Download', 'download', () => void download(rel, e));
    if (!inL0(rel)) item('Delete', 'delete', () => openDelete([rel]));
    anchor.parentElement?.appendChild(menu);
    openMenuEl = menu;
    setTimeout(() => document.addEventListener('click', closeMenu, { once: true }), 0);
  }

  async function download(rel: string, e: FileEntry): Promise<void> {
    try {
      await host.api.download(`/api/files/download?path=${encodeURIComponent(rel)}`, e.dir ? `${e.name}.zip` : e.name);
    } catch (err) {
      host.toast(`Download failed: ${err instanceof Error ? err.message : 'unknown'}`, 'error');
    }
  }

  // ---- bars ----------------------------------------------------------
  function paintBars(): void {
    if (clipBar) {
      clipBar.innerHTML = '';
      if (clipboard) {
        clipBar.hidden = false;
        clipBar.append(h('span', '', `${clipboard.mode === 'copy' ? 'Copying' : 'Cutting'} ${clipboard.paths.length} item${clipboard.paths.length === 1 ? '' : 's'}`));
        // Paste lands in a private L2 folder; copying out of L0/L1 reads
        // source and writes private state.
        if (inL2(cwd)) clipBar.appendChild(btn('Paste here', () => void paste()));
        clipBar.appendChild(btn('Cancel', () => { clipboard = null; paintBars(); }));
      } else clipBar.hidden = true;
    }
    if (selBar) {
      selBar.innerHTML = '';
      if (selected.size) {
        selBar.hidden = false;
        selBar.append(
          h('span', '', `${selected.size} selected`),
          btn('Select all', () => { selected = new Set(entries.map((e) => e.name)); paint(); paintBars(); }),
          btn('Copy', () => { clipboard = { mode: 'copy', paths: [...selected].map((n) => join(cwd, n)) }; paintBars(); }),
        );
        if (inL2(cwd)) {
          selBar.append(btn('Cut', () => { clipboard = { mode: 'cut', paths: [...selected].map((n) => join(cwd, n)) }; paintBars(); }));
        }
        if (!inL0(cwd)) selBar.appendChild(btn('Delete', () => openDelete([...selected].map((n) => join(cwd, n)))));
        selBar.appendChild(btn('Clear', () => { selected = new Set(); paint(); paintBars(); }));
      } else selBar.hidden = true;
    }
  }
  function btn(label: string, run: () => void): El {
    const b = h('button', 'files-btn', label) as HTMLButtonElement;
    b.addEventListener('click', run);
    return b;
  }

  async function paste(): Promise<void> {
    if (!clipboard || !inL2(cwd)) return;
    try {
      if (clipboard.mode === 'copy') {
        await host.api.post('/api/files/copy', { from: clipboard.paths, toDir: cwd });
      } else {
        for (const from of clipboard.paths) {
          await host.api.post('/api/files/rename', { from, to: join(cwd, from.split('/').pop()!) });
        }
        clipboard = null;
      }
      notice('Pasted.');
      await open(cwd, true);
    } catch (err) {
      notice(err instanceof Error ? err.message : 'paste failed', 'error');
    }
    paintBars();
  }

  // ---- dialogs ---------------------------------------------------------
  function dialog(title: string): { card: El; close: () => void } {
    if (!dialogBack) return { card: h('div', ''), close: () => {} };
    dialogBack.innerHTML = '';
    dialogBack.hidden = false;
    const card = h('div', 'files-dialog');
    card.appendChild(h('h3', '', title));
    dialogBack.appendChild(card);
    const close = () => { if (dialogBack) { dialogBack.hidden = true; dialogBack.innerHTML = ''; } };
    dialogBack.onclick = (ev) => { if (ev.target === dialogBack) close(); };
    return { card, close };
  }
  function dialogButtons(card: El, primaryLabel: string, onPrimary: () => void, close: () => void): void {
    const row = h('div', 'files-dialog-btns');
    const primary = h('button', 'files-btn primary', primaryLabel) as HTMLButtonElement;
    primary.addEventListener('click', onPrimary);
    row.append(btn('Cancel', close), primary);
    card.appendChild(row);
  }
  function nameField(card: El, value: string): HTMLInputElement {
    const input = document.createElement('input');
    input.type = 'text'; input.value = value; input.className = 'files-input';
    card.appendChild(input);
    setTimeout(() => { input.focus(); input.select(); }, 0);
    return input;
  }

  function openCreate(kind: 'file' | 'folder'): void {
    const { card, close } = dialog(kind === 'file' ? 'Create file' : 'Create folder');
    const input = nameField(card, '');
    input.placeholder = kind === 'file' ? 'name.txt' : 'folder name';
    const save = async () => {
      const name = input.value.trim();
      if (!name || name.includes('/')) { notice('A name, not a path.', 'error'); return; }
      try {
        if (kind === 'folder') await host.api.post('/api/files/mkdir', { path: join(cwd, name) });
        else await host.api.post('/api/files/write', { path: join(cwd, name), content: '' });
        close();
        await open(cwd, true);
      } catch (err) { notice(err instanceof Error ? err.message : 'create failed', 'error'); close(); }
    };
    input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') void save(); });
    dialogButtons(card, 'Create', () => void save(), close);
  }

  function openRename(e: FileEntry): void {
    const { card, close } = dialog(`Rename ${e.name}`);
    const input = nameField(card, e.name);
    const save = async () => {
      const name = input.value.trim();
      if (!name || name.includes('/')) { notice('A name, not a path.', 'error'); return; }
      try {
        await host.api.post('/api/files/rename', { from: join(cwd, e.name), to: join(cwd, name) });
        close();
        await open(cwd, true);
      } catch (err) { notice(err instanceof Error ? err.message : 'rename failed', 'error'); close(); }
    };
    input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') void save(); });
    dialogButtons(card, 'Rename', () => void save(), close);
  }

  function openDelete(paths: string[]): void {
    const { card, close } = dialog(`Delete ${paths.length} item${paths.length === 1 ? '' : 's'}?`);
    card.appendChild(h('p', 'muted', 'This deletes the selected files. Private L2 history or the validated product commit keeps a recoverable record.'));
    const list = h('ul', 'files-delete-list');
    for (const p of paths.slice(0, 12)) list.appendChild(h('li', '', p));
    if (paths.length > 12) list.appendChild(h('li', '', `…and ${paths.length - 12} more`));
    card.appendChild(list);
    dialogButtons(card, 'Delete', () => {
      void (async () => {
        try {
          await host.api.post('/api/files/delete', { paths });
          clipboard = clipboard && clipboard.paths.some((p) => paths.includes(p)) ? null : clipboard;
          close();
          await open(cwd, true);
        } catch (err) { notice(err instanceof Error ? err.message : 'delete failed', 'error'); close(); }
      })();
    }, close);
  }

  async function openEditor(rel: string): Promise<void> {
    let file: FileContent;
    try {
      file = await host.api.get<FileContent>(`/api/files/read?edit=1&path=${encodeURIComponent(rel)}`);
    } catch (err) {
      notice(err instanceof Error ? err.message : 'could not open the editor', 'error');
      return;
    }
    const { card, close } = dialog(rel);
    if (file.binary) {
      card.appendChild(h('p', 'muted', 'Binary files cannot be edited here. Download the file to work with it.'));
      dialogButtons(card, 'Close', close, close);
      return;
    }
    if (file.tooBig) {
      card.appendChild(h('p', 'muted', `This file is ${fmtSize(file.size)} — editing is refused over 1 MB, as in v1.`));
      dialogButtons(card, 'Close', close, close);
      return;
    }
    const area = document.createElement('textarea');
    area.className = 'files-editor';
    area.rows = 18;
    area.value = file.content ?? '';
    area.spellcheck = false;
    if (inL0(rel)) {
      // L0 ships in the image: the editor is a reader here.
      area.readOnly = true;
      card.appendChild(h('p', 'muted', 'L0 is the read-only CA runtime — program files are not edited here. Edit shipped product source in L1, or copy into private L2 for private files.'));
      card.appendChild(area);
      dialogButtons(card, 'Close', close, close);
      return;
    }
    card.appendChild(area);
    dialogButtons(card, 'Save', () => {
      void (async () => {
        try {
          const res = await host.api.post<{ commit?: string }>('/api/files/write', { path: rel, content: area.value });
          close();
          notice(inL1(rel) ? `Saved ${rel} as validated product commit ${res.commit ?? ''}.` : `Saved ${rel}.`);
          await preview(rel);
        } catch (err) { notice(err instanceof Error ? err.message : 'save failed', 'error'); close(); }
      })();
    }, close);
  }

  return {
    mount(el) {
      root = el;
      live = true;
      listEl = el.querySelector('[data-role="list"]');
      previewEl = el.querySelector('[data-role="preview"]');
      clipBar = el.querySelector('[data-role="clipbar"]');
      selBar = el.querySelector('[data-role="selbar"]');
      noticeEl = el.querySelector('[data-role="notice"]');
      dialogBack = el.querySelector('[data-role="dialog"]');
      pathInput = el.querySelector('[data-role="path"]');
      const wire = (role: string, run: () => void) => {
        el.querySelector(`[data-role="${role}"]`)?.addEventListener('click', run);
      };
      newFileBtn = el.querySelector('[data-role="new-file"]');
      newFolderBtn = el.querySelector('[data-role="new-folder"]');
      wire('up', () => { if (cwd) void open(parentOf(cwd)); });
      wire('home', () => void open('L2'));
      wire('refresh', () => void open(cwd, true, 'none'));
      wire('new-file', () => openCreate('file'));
      wire('new-folder', () => openCreate('folder'));
      const onPop = (): void => {
        if (!live) return;
        const dir = folderFromHash();
        if (dir === null || dir === cwd) return;
        void open(dir, false, 'none');
      };
      window.addEventListener('popstate', onPop);
      unsubs = [
        () => window.removeEventListener('popstate', onPop),
        host.events.on('file-explorer.refresh', () => { void open(cwd, true, 'none'); }),
        host.events.on('file-explorer.up', () => {
          if (cwd) void open(parentOf(cwd));
          else notice('Already at the virtual root.', 'info');
        }),
        host.events.on('file-explorer.new-file', () => {
          if (inL2(cwd)) openCreate('file');
          else notice('New files can only be created in the private L2 layer — use Home first.', 'error');
        }),
        host.events.on('file-explorer.new-folder', () => {
          if (inL2(cwd)) openCreate('folder');
          else notice('New folders can only be created in the private L2 layer — use Home first.', 'error');
        }),
      ];
      pathInput?.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') void open((pathInput!.value || '').replace(/^\/+|\/+$/g, ''));
      });
      listEl?.addEventListener('keydown', (ev) => {
        if (!entries.length) return;
        const idx = Math.max(0, entries.findIndex((e) => e.name === activeName));
        if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
          ev.preventDefault();
          const next = entries[Math.min(entries.length - 1, Math.max(0, idx + (ev.key === 'ArrowDown' ? 1 : -1)))];
          activeName = next.name;
          paint();
          listEl?.querySelector(`[data-name="${CSS.escape(next.name)}"]`)?.scrollIntoView({ block: 'nearest' });
        } else if (ev.key === 'Enter') {
          const e = entries[idx];
          if (e) void activate(e);
        } else if (ev.key === ' ') {
          ev.preventDefault();
          const e = entries[idx];
          if (e && cwd !== '') { if (selected.has(e.name)) selected.delete(e.name); else selected.add(e.name); paint(); paintBars(); }
        }
      });
      const initialDir = folderFromHash() ?? 'L2';
      void open(initialDir, false, 'replace');
    },
    unmount() {
      live = false;
      for (const off of unsubs) off();
      unsubs = [];
      root = null; listEl = null; previewEl = null; pathInput = null;
      clipBar = null; selBar = null; noticeEl = null; dialogBack = null;
      host.shell.clearContext('files');
    },
  };
}

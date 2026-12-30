import type { ModuleHostApi, ModuleStore } from 'ca:host';

// Time Travel (Fidelity Step 7, D-F-2): v1's page restored — the
// timeline of commits with action-colored file pills, the detail
// panel with Travel and Revert behind preview dialogs, and the modal
// diff. Travel hard-resets the layer (the head left behind is
// preserved for the return trip); Revert lands as a new history
// point with inverse changes. Both execute in the backend as admin
// actions. All record content renders via textContent.

interface FileChange { status: 'A' | 'M' | 'D'; path: string }
interface Entry { hash: string; ts: number; subject: string; files: FileChange[]; scope?: 'private' | 'system'; layerLabel?: string }
type TimeScope = 'private' | 'system' | 'all';
interface CommitDetail { hash: string; subject: string; files: string[]; diff: string }
interface Preview { files: FileChange[]; diff: string; diffTruncated: boolean }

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
function relTime(ts: number): string {
  const s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  const unit = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'} ago`;
  if (s < 60) return 'just now';
  if (s < 3600) return unit(Math.floor(s / 60), 'minute');
  if (s < 86400) return unit(Math.floor(s / 3600), 'hour');
  if (s < 86400 * 30) return unit(Math.floor(s / 86400), 'day');
  return new Date(ts).toLocaleDateString();
}
const STATUS_WORD = { A: 'added', M: 'changed', D: 'deleted' } as const;
const PAGE_SIZE = 100;

export function createStore(host: ModuleHostApi): ModuleStore {
  let root: El | null = null;
  let entries: Entry[] = [];
  let page = 0;
  let filter = '';
  let selectedHash = '';
  let scope: TimeScope = 'private';
  let live = false;
  let unsubs: Array<() => void> = [];
  const selectedScope = (e: Entry): 'private' | 'system' => e.scope ?? (scope === 'system' ? 'system' : 'private');

  const $ = <T extends Element = HTMLElement>(sel: string): T | null => root?.querySelector(sel) as T | null;

  async function publishContext(): Promise<void> {
    const label = scope === 'private' ? 'Private layer (L2)' : scope === 'system' ? 'System layer (L1)' : 'Both layers';
    const count = entries.length;
    const filterText = filter ? ` · filter “${filter}”` : '';
    const summary = `Time Travel — ${label}; ${count} commit${count === 1 ? '' : 's'}${filterText}.`;
    const ok = await host.shell.publishContext('time-travel', { summary, actions: ['open', 'refresh'] });
    if (!live && ok) host.shell.clearContext('time-travel');
  }

  function setScope(next: TimeScope): void {
    scope = next;
    const select = $<HTMLSelectElement>('[data-role="scope"]');
    if (select) select.value = next;
    selectedHash = '';
    filter = '';
    const filterInput = $<HTMLInputElement>('[data-role="filter"]');
    if (filterInput) filterInput.value = '';
    void load();
  }

  function filtered(): Entry[] {
    if (!filter) return entries;
    const q = filter.toLowerCase();
    return entries.filter((e) => e.files.some((f) => f.path.toLowerCase().includes(q)));
  }

  function paintList(): void {
    const list = $('[data-role="list"]');
    const pager = $('[data-role="pager"]');
    if (!list || !pager) return;
    list.innerHTML = '';
    const rows = filtered();
    if (!rows.length) {
      list.appendChild(h('p', 'tt-note', entries.length ? 'No commits touch a file matching the filter.' : 'No commits yet — the layer’s history starts with its first change.'));
      pager.innerHTML = '';
      return;
    }
    const pages = Math.ceil(rows.length / PAGE_SIZE);
    page = Math.min(page, pages - 1);
    const slice = rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
    for (const e of slice) {
      const isCurrent = entries.length > 0 && e.hash === entries[0].hash && page === 0 && rows === entries;
      const b = h('button', `tt-row${e.hash === selectedHash ? ' selected' : ''}`) as HTMLButtonElement;
      const main = h('span', 'tt-row-main');
      const timeRow = h('span', 'tt-row-time');
      timeRow.append(h('span', `tt-rel${isCurrent ? ' current' : ''}`, relTime(e.ts)));
      if (isCurrent) timeRow.appendChild(h('span', 'tt-current-pill', 'Current'));
      timeRow.appendChild(h('span', 'tt-date', new Date(e.ts).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })));
      main.appendChild(timeRow);
      main.appendChild(h('span', 'tt-row-subject', e.subject));
      main.appendChild(h('span', 'tt-pill more', e.layerLabel ?? (selectedScope(e) === 'system' ? 'System' : 'Private')));
      const pills = h('span', 'tt-pills');
      for (const f of e.files.slice(0, 6)) pills.appendChild(h('span', `tt-pill st-${f.status}`, f.path.split('/').pop() || f.path));
      if (e.files.length > 6) pills.appendChild(h('span', 'tt-pill more', `+${e.files.length - 6} more`));
      if (!e.files.length) pills.appendChild(h('span', 'tt-pill more', 'no file changes'));
      main.appendChild(pills);
      const node = h('span', `tt-node${isCurrent ? ' current' : ''}`);
      b.append(node, main);
      b.addEventListener('click', () => { selectedHash = e.hash; paintList(); void showCommit(e); });
      list.appendChild(b);
    }
    pager.innerHTML = '';
    if (pages > 1) {
      const prev = h('button', 'tt-btn', 'Previous') as HTMLButtonElement;
      prev.disabled = page === 0;
      prev.addEventListener('click', () => { page--; paintList(); });
      const next = h('button', 'tt-btn', 'Next') as HTMLButtonElement;
      next.disabled = page >= pages - 1;
      next.addEventListener('click', () => { page++; paintList(); });
      pager.append(prev, h('span', 'tt-page-label', `Page ${page + 1} of ${pages}`), next);
    }
  }

  function diffPre(diff: string): El {
    const pre = h('pre', 'tt-diff');
    if (diff.length > 1_000_000) {
      pre.textContent = 'This diff is larger than 1 MB and is not rendered — narrow it by file in the version record.';
      return pre;
    }
    for (const line of diff.split('\n')) {
      const span = document.createElement('span');
      span.className =
        line.startsWith('@@') ? 'tt-hunk'
        : line.startsWith('diff ') || line.startsWith('index ') || line.startsWith('---') || line.startsWith('+++') ? 'tt-meta'
        : line.startsWith('+') ? 'tt-add'
        : line.startsWith('-') ? 'tt-del'
        : 'tt-ctx';
      span.textContent = line + '\n';
      pre.appendChild(span);
    }
    return pre;
  }

  function modal(title: string): { card: El; close: () => void } {
    const back = $('[data-role="modal"]');
    if (!back) return { card: h('div', ''), close: () => {} };
    back.innerHTML = '';
    back.hidden = false;
    const card = h('div', 'tt-modal-card');
    card.appendChild(h('h3', '', title));
    back.appendChild(card);
    const close = () => { back.hidden = true; back.innerHTML = ''; };
    back.onclick = (ev) => { if (ev.target === back) close(); };
    return { card, close };
  }
  function modalButtons(card: El, primaryLabel: string, onPrimary: () => void, close: () => void): void {
    const row = h('div', 'tt-modal-btns');
    const cancel = h('button', 'tt-btn', 'Cancel') as HTMLButtonElement;
    cancel.addEventListener('click', close);
    const primary = h('button', 'tt-btn primary', primaryLabel) as HTMLButtonElement;
    primary.addEventListener('click', onPrimary);
    row.append(cancel, primary);
    card.appendChild(row);
  }

  async function showCommit(e: Entry): Promise<void> {
    const detail = $('[data-role="detail"]');
    if (!detail) return;
    detail.innerHTML = '';
    const head = h('div', 'tt-detail-head');
    head.appendChild(h('h2', 'tt-detail-subject', e.subject));
    const meta = h('div', 'tt-detail-meta');
    meta.append(h('span', 'tt-hash', e.hash), h('span', '', relTime(e.ts)), h('span', 'muted', new Date(e.ts).toLocaleString()));
    const counts = { A: 0, M: 0, D: 0 };
    for (const f of e.files) counts[f.status]++;
    for (const st of ['A', 'M', 'D'] as const) {
      if (counts[st]) meta.appendChild(h('span', `tt-count st-${st}`, `${counts[st]} ${STATUS_WORD[st]}`));
    }
    head.appendChild(meta);
    const actions = h('div', 'tt-detail-actions');
    const isCurrent = entries.length > 0 && e.hash === entries[0].hash;
    const travel = h('button', 'tt-btn primary', 'Travel In Time') as HTMLButtonElement;
    travel.disabled = isCurrent;
    travel.title = isCurrent ? 'You are standing at this commit.' : 'Hard-reset the layer to this commit (the head you leave is preserved).';
    travel.addEventListener('click', () => void openTravel(e));
    const revert = h('button', 'tt-btn', 'Revert Changes') as HTMLButtonElement;
    revert.addEventListener('click', () => void openRevert(e));
    const diffBtn = h('button', 'tt-btn', 'View diff') as HTMLButtonElement;
    diffBtn.addEventListener('click', () => void openDiff(e));
    actions.append(travel, revert, diffBtn);
    head.appendChild(actions);
    detail.appendChild(head);
    const filesBox = h('div', 'tt-detail-files');
    filesBox.appendChild(h('h3', '', 'Changed files'));
    if (!e.files.length) filesBox.appendChild(h('p', 'muted', 'No file changes in this commit.'));
    for (const f of e.files) {
      const b = h('button', 'tt-file') as HTMLButtonElement;
      b.append(h('span', `tt-pill st-${f.status}`, f.status), h('span', '', f.path));
      b.title = 'Show this file’s history';
      b.addEventListener('click', () => void showFileHistory(f.path));
      filesBox.appendChild(b);
    }
    detail.appendChild(filesBox);
  }

  async function openDiff(e: Entry): Promise<void> {
    const { card, close } = modal(`${e.hash} — ${e.subject}`);
    card.appendChild(h('p', 'muted', 'Loading the diff…'));
    try {
      const res = await host.api.get<{ commit: CommitDetail }>(`/api/versioning/commit/${e.hash}?scope=${selectedScope(e)}`);
      card.querySelector('p')?.remove();
      card.appendChild(diffPre(res.commit.diff));
    } catch (err) {
      card.appendChild(h('p', 'tt-err', err instanceof Error ? err.message : 'diff failed'));
    }
    modalButtons(card, 'Close', close, close);
  }

  function previewFiles(card: El, preview: Preview): void {
    const list = h('ul', 'tt-preview-files');
    for (const f of preview.files.slice(0, 30)) {
      const li = h('li', '');
      li.append(h('span', `tt-pill st-${f.status}`, f.status), document.createTextNode(` ${f.path}`));
      list.appendChild(li);
    }
    if (preview.files.length > 30) list.appendChild(h('li', 'muted', `…and ${preview.files.length - 30} more`));
    if (!preview.files.length) list.appendChild(h('li', 'muted', 'No file changes.'));
    card.appendChild(list);
    if (preview.diff) card.appendChild(diffPre(preview.diff));
    if (preview.diffTruncated) card.appendChild(h('p', 'muted', 'The diff preview is truncated.'));
  }

  async function openTravel(e: Entry): Promise<void> {
    const { card, close } = modal(`Travel to ${e.hash}?`);
    const chosen = selectedScope(e);
    card.appendChild(h('p', '', `This hard-resets the ${chosen === 'system' ? 'editable product layer (L1)' : 'private L2 layer'} to this commit. The head you leave behind is preserved, so you can travel forward again. The other layer is never touched.`));
    try {
      const res = await host.api.get<{ preview: Preview }>(`/api/versioning/preview-travel?hash=${e.hash}&scope=${chosen}`);
      previewFiles(card, res.preview);
    } catch (err) {
      card.appendChild(h('p', 'tt-err', err instanceof Error ? err.message : 'preview failed'));
      return;
    }
    modalButtons(card, 'Travel In Time', () => {
      void (async () => {
        try {
          const r = await host.api.post<{ head: string; preservedHead: string | null }>('/api/versioning/travel', { hash: e.hash, scope: chosen });
          if (r.preservedHead) { localStorage.setItem('ca2-tt-preserved', r.preservedHead); localStorage.setItem('ca2-tt-preserved-scope', chosen); }
          host.toast(`Travelled to ${r.head}.`, 'success');
          close();
          await load();
          paintBanner();
        } catch (err) {
          host.toast(`Travel failed: ${err instanceof Error ? err.message : 'unknown'}`, 'error');
          close();
        }
      })();
    }, close);
  }

  async function openRevert(e: Entry): Promise<void> {
    const { card, close } = modal(`Revert ${e.hash}?`);
    const chosen = selectedScope(e);
    card.appendChild(h('p', '', 'This creates a new history point that undoes this commit’s changes. The original commit stays in the record.'));
    try {
      const res = await host.api.get<{ preview: Preview }>(`/api/versioning/preview-revert?hash=${e.hash}&scope=${chosen}`);
      previewFiles(card, res.preview);
    } catch (err) {
      card.appendChild(h('p', 'tt-err', err instanceof Error ? err.message : 'preview failed'));
      return;
    }
    modalButtons(card, 'Revert Changes', () => {
      void (async () => {
        try {
          const r = await host.api.post<{ head: string }>('/api/versioning/revert', { hash: e.hash, scope: chosen });
          host.toast(`Reverted as ${r.head}.`, 'success');
          close();
          await load();
        } catch (err) {
          // v1's shape: a readable summary up front, the raw backend
          // error kept in an expandable technical-details block.
          card.innerHTML = '';
          card.appendChild(h('h3', '', 'That revert could not be applied'));
          card.appendChild(h('p', '', 'The commit’s changes conflict with later work, so nothing was changed — the attempt was aborted cleanly. Reverting by hand (or asking the agent to) is the way through.'));
          const det = document.createElement('details');
          det.append(h('summary', '', 'Technical details'), h('pre', 'tt-tech', err instanceof Error ? err.message : 'unknown error'));
          card.appendChild(det);
          modalButtons(card, 'Close', close, close);
        }
      })();
    }, close);
  }

  function paintBanner(): void {
    const banner = $('[data-role="banner"]');
    if (!banner) return;
    const preserved = localStorage.getItem('ca2-tt-preserved');
    const preservedScope = localStorage.getItem('ca2-tt-preserved-scope') === 'system' ? 'system' : 'private';
    banner.innerHTML = '';
    if (!preserved) { banner.hidden = true; return; }
    banner.hidden = false;
    banner.append(
      icon('history'),
      h('span', '', `You have travelled. The ${preservedScope === 'system' ? 'System' : 'Private'} head you left is preserved at ${preserved}.`),
    );
    const back = h('button', 'tt-btn primary', 'Return to the preserved head') as HTMLButtonElement;
    back.addEventListener('click', () => {
      void (async () => {
        try {
          await host.api.post('/api/versioning/travel', { hash: preserved, scope: preservedScope });
          localStorage.removeItem('ca2-tt-preserved');
          localStorage.removeItem('ca2-tt-preserved-scope');
          host.toast('Returned to the preserved head.', 'success');
          await load();
          paintBanner();
        } catch (err) {
          host.toast(`Return failed: ${err instanceof Error ? err.message : 'unknown'}`, 'error');
        }
      })();
    });
    const dismiss = h('button', 'tt-btn', 'Dismiss') as HTMLButtonElement;
    dismiss.addEventListener('click', () => { localStorage.removeItem('ca2-tt-preserved'); localStorage.removeItem('ca2-tt-preserved-scope'); paintBanner(); });
    banner.append(back, dismiss);
  }

  async function showFileHistory(relPath: string): Promise<void> {
    const detail = $('[data-role="detail"]');
    if (!detail) return;
    const res = await host.api.get<{ entries: Entry[] }>(`/api/versioning/file?path=${encodeURIComponent(relPath)}`);
    detail.innerHTML = '';
    detail.appendChild(h('h2', 'tt-detail-subject', `History of ${relPath}`));
    if (!res.entries.length) {
      detail.appendChild(h('p', 'muted', 'No commits touch this file yet.'));
      return;
    }
    for (const e of res.entries) {
      const full = entries.find((x) => x.hash === e.hash);
      const b = h('button', 'tt-file') as HTMLButtonElement;
      b.textContent = `${e.hash} · ${e.subject} — ${new Date(e.ts).toLocaleString()}`;
      b.addEventListener('click', () => { if (full) { selectedHash = full.hash; paintList(); void showCommit(full); } });
      detail.appendChild(b);
    }
  }

  async function load(): Promise<void> {
    const res = await host.api.get<{ entries: Entry[] }>(`/api/versioning/log?detailed=1&limit=200&scope=${scope}`);
    entries = res.entries;
    page = 0;
    if (selectedHash && !entries.some((e) => e.hash === selectedHash)) selectedHash = '';
    paintList();
    void publishContext();
  }

  return {
    mount(el) {
      root = el;
      live = true;
      const filterInput = $<HTMLInputElement>('[data-role="filter"]');
      filterInput?.addEventListener('input', () => {
        filter = filterInput.value.trim();
        page = 0;
        paintList();
        void publishContext();
      });
      const scopeSelect = $<HTMLSelectElement>('[data-role="scope"]');
      scopeSelect?.addEventListener('change', () => setScope(scopeSelect.value as TimeScope));
      $('[data-role="refresh"]')?.addEventListener('click', () => void load());
      unsubs = [
        host.events.on('time-travel.refresh', () => { void load(); }),
        host.events.on('time-travel.layer-private', () => setScope('private')),
        host.events.on('time-travel.layer-system', () => setScope('system')),
        host.events.on('time-travel.layer-all', () => setScope('all')),
      ];
      paintBanner();
      void load();
    },
    unmount() {
      live = false;
      for (const off of unsubs) off();
      unsubs = [];
      root = null;
      host.shell.clearContext('time-travel');
    },
  };
}

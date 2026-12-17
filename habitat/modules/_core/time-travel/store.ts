import type { ModuleHostApi, ModuleStore } from 'ca:host';

// Time Travel (Phase 3 Step 6): the writable layer's history as a
// page — the commit list over modules/ and spaces/, each commit's
// files and diff, and a per-file history lookup. Read-only by the
// phase's design: reverting a change is an agent action through chat,
// where it passes the consent gate like every other write.

interface Entry { hash: string; ts: number; subject: string }
interface CommitDetail { hash: string; subject: string; files: string[]; diff: string }

export function createStore(host: ModuleHostApi): ModuleStore {
  let root: HTMLElement | null = null;
  const $ = <T extends Element = HTMLElement>(sel: string): T | null => root?.querySelector(sel) as T | null;

  async function showCommit(hash: string): Promise<void> {
    const detail = $<HTMLElement>('[data-role="detail"]');
    if (!detail) return;
    detail.replaceChildren();
    const loading = document.createElement('p');
    loading.className = 'tt-note';
    loading.textContent = 'Loading…';
    detail.appendChild(loading);
    const res = await host.api.get(`/api/versioning/commit/${hash}`) as { commit: CommitDetail };
    const c = res.commit;
    detail.replaceChildren();
    const title = document.createElement('h3');
    title.className = 'tt-subject';
    title.textContent = `${c.hash} — ${c.subject}`;
    detail.appendChild(title);
    for (const f of c.files) {
      const fb = document.createElement('button');
      fb.type = 'button';
      fb.className = 'tt-file';
      fb.textContent = f;
      fb.title = 'Show this file’s history';
      fb.addEventListener('click', () => { void showFileHistory(f); });
      detail.appendChild(fb);
    }
    const pre = document.createElement('pre');
    pre.className = 'tt-diff';
    for (const line of c.diff.split('\n')) {
      const span = document.createElement('span');
      span.className = line.startsWith('+') && !line.startsWith('+++') ? 'tt-add' : line.startsWith('-') && !line.startsWith('---') ? 'tt-del' : 'tt-ctx';
      span.textContent = line + '\n';
      pre.appendChild(span);
    }
    detail.appendChild(pre);
  }

  async function showFileHistory(relPath: string): Promise<void> {
    const detail = $<HTMLElement>('[data-role="detail"]');
    if (!detail) return;
    const res = await host.api.get(`/api/versioning/file?path=${encodeURIComponent(relPath)}`) as { entries: Entry[] };
    detail.replaceChildren();
    const title = document.createElement('h3');
    title.className = 'tt-subject';
    title.textContent = `History of ${relPath}`;
    detail.appendChild(title);
    if (!res.entries.length) {
      const p = document.createElement('p');
      p.className = 'tt-note';
      p.textContent = 'No commits touch this file yet.';
      detail.appendChild(p);
      return;
    }
    for (const e of res.entries) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tt-file';
      b.textContent = `${e.hash} · ${e.subject} — ${new Date(e.ts).toLocaleString()}`;
      b.addEventListener('click', () => { void showCommit(e.hash); });
      detail.appendChild(b);
    }
  }

  return {
    mount(el: HTMLElement): void {
      root = el;
      void (async () => {
        const list = $<HTMLElement>('[data-role="list"]');
        if (!list) return;
        const res = await host.api.get('/api/versioning/log?limit=100') as { entries: Entry[] };
        list.replaceChildren();
        if (!res.entries.length) {
          const p = document.createElement('div');
          p.className = 'tt-note';
          p.textContent = 'No commits yet — the layer’s history starts with its first change.';
          list.appendChild(p);
          return;
        }
        for (const e of res.entries) {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'tt-row';
          const subj = document.createElement('span');
          subj.className = 'tt-row-subject';
          subj.textContent = e.subject;
          const meta = document.createElement('span');
          meta.className = 'tt-row-meta';
          meta.textContent = `${e.hash} · ${new Date(e.ts).toLocaleString()}`;
          b.append(subj, meta);
          b.addEventListener('click', () => { void showCommit(e.hash); });
          list.appendChild(b);
        }
      })();
    },
    unmount(): void { root = null; },
  };
}

import type { ModuleHostApi, ModuleStore } from 'ca:host';

// Skills (Phase 4 Step 4; Fidelity Step 8; OS-fit 0.116.0): the catalog
// page. The list comes from the core's skills index (front matter only) —
// the same catalog the engine injects into each turn's transient context.
// The body reader renders the skill the way v1 consumed it: front matter
// parsed into a header (name, description, placement), the markdown
// body rendered through the sentinel discipline (escape-first, so
// skill text still never becomes live markup — only its markdown
// structure renders).

interface SkillEntry { id: string; name: string; description: string; placement?: string; error?: string }

function el(tag: string, cls: string, text?: string): HTMLElement {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** Split a SKILL.md into its front matter block and body text. */
function splitFrontMatter(raw: string): { fm: string; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw);
  if (!m) return { fm: '', body: raw };
  return { fm: m[1], body: raw.slice(m[0].length) };
}

export function createStore(host: ModuleHostApi): ModuleStore {
  let root: HTMLElement | null = null;
  let skills: SkillEntry[] = [];
  let selectedId = '';
  let live = false;
  let unsub: (() => void) | null = null;

  async function publishContext(): Promise<void> {
    const valid = skills.filter((s) => !s.error).length;
    const selected = skills.find((s) => s.id === selectedId && !s.error);
    const unreadable = skills.length - valid;
    const summary = selected
      ? `Skills — reading “${selected.name}”; ${valid} usable skill${valid === 1 ? '' : 's'} in the catalog.`
      : `Skills — ${valid} usable skill${valid === 1 ? '' : 's'} in the catalog${unreadable ? ` (${unreadable} unreadable)` : ''}.`;
    const ok = await host.shell.publishContext('skills', { summary, actions: ['open', 'refresh'] });
    if (!live && ok) host.shell.clearContext('skills');
  }

  function paintSelection(): void {
    const items = root?.querySelectorAll<HTMLButtonElement>('.skills-item');
    if (!items) return;
    for (const item of items) {
      const on = item.dataset.skillId === selectedId;
      item.classList.toggle('selected', on);
      item.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  }

  async function showBody(entry: SkillEntry): Promise<void> {
    const body = root?.querySelector('[data-role="body"]');
    if (!body) return;
    body.textContent = 'Reading…';
    try {
      const res = await host.api.get(`/api/skills/${encodeURIComponent(entry.id)}`) as { skill: { body: string } };
      const { body: md } = splitFrontMatter(res.skill.body);
      body.innerHTML = '';
      const head = el('div', 'skills-detail-head');
      head.appendChild(el('h3', 'skills-detail-name', entry.name));
      head.appendChild(el('p', 'skills-detail-desc', entry.description));
      const chips = el('div', 'skills-chips');
      chips.appendChild(el('span', 'skills-chip', `placement: ${entry.placement ?? 'transient'} — catalog in every turn, body read on demand`));
      chips.appendChild(el('span', 'skills-chip', `skills/${entry.id}/SKILL.md`));
      head.appendChild(chips);
      body.appendChild(head);
      const rendered = host.markdown.render(md);
      rendered.classList.add('skills-rendered');
      body.appendChild(rendered);
    } catch {
      body.textContent = 'That skill could not be read.';
    }
  }

  async function loadCatalog(): Promise<void> {
    const headline = root?.querySelector('[data-role="headline"]');
    const list = root?.querySelector('[data-role="list"]');
    if (!list) return;
    try {
      const res = await host.api.get('/api/skills') as { skills: SkillEntry[] };
      skills = res.skills ?? [];
    } catch {
      if (headline) headline.textContent = 'The skills index could not be read.';
      void publishContext();
      return;
    }
    if (selectedId && !skills.some((s) => s.id === selectedId && !s.error)) selectedId = '';
    const valid = skills.filter((s) => !s.error).length;
    if (headline) headline.textContent = skills.length
      ? `${valid} skill${valid === 1 ? '' : 's'} in the catalog${skills.length - valid ? ` · ${skills.length - valid} unreadable (listed below)` : ''}`
      : 'No skills yet — the first one arrives when a repeated task earns it.';
    list.innerHTML = '';
    for (const s of skills) {
      const item = el('button', 'skills-item') as HTMLButtonElement;
      item.type = 'button';
      item.dataset.skillId = s.id;
      item.setAttribute('aria-pressed', s.id === selectedId ? 'true' : 'false');
      if (s.id === selectedId) item.classList.add('selected');
      item.appendChild(el('span', 'skills-item-name', s.name));
      item.appendChild(el('span', 'skills-item-desc', s.error ? `⚠ ${s.error}` : s.description));
      if (!s.error) item.appendChild(el('span', 'skills-chip small', `placement: ${s.placement ?? 'transient'}`));
      if (!s.error) item.addEventListener('click', () => {
        selectedId = s.id;
        paintSelection();
        void showBody(s);
        void publishContext();
      });
      list.appendChild(item);
    }
    void publishContext();
  }

  return {
    async mount(stageEl) {
      root = stageEl;
      live = true;
      unsub = host.events.on('skills.refresh', () => { void loadCatalog(); });
      await loadCatalog();
    },
    unmount() {
      live = false;
      unsub?.();
      unsub = null;
      root = null;
      host.shell.clearContext('skills');
    },
  };
}

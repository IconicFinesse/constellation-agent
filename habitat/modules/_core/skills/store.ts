import type { ModuleHostApi, ModuleStore } from 'ca:host';
import { renderMarkdown } from './markdown.js';

// Skills (Phase 4 Step 4; Fidelity Step 8): the catalog page. The list
// comes from the core's skills index (front matter only) — the same
// catalog the engine injects into each turn's transient context. The
// body reader renders the skill the way v1 consumed it: front matter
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
      const rendered = renderMarkdown(md);
      rendered.classList.add('skills-rendered');
      body.appendChild(rendered);
    } catch {
      body.textContent = 'That skill could not be read.';
    }
  }

  return {
    async mount(stageEl) {
      root = stageEl;
      const headline = stageEl.querySelector('[data-role="headline"]');
      const list = stageEl.querySelector('[data-role="list"]');
      if (!list) return;
      let skills: SkillEntry[] = [];
      try {
        const res = await host.api.get('/api/skills') as { skills: SkillEntry[] };
        skills = res.skills ?? [];
      } catch {
        if (headline) headline.textContent = 'The skills index could not be read.';
        return;
      }
      const valid = skills.filter((s) => !s.error).length;
      if (headline) headline.textContent = skills.length
        ? `${valid} skill${valid === 1 ? '' : 's'} in the catalog${skills.length - valid ? ` · ${skills.length - valid} unreadable (listed below)` : ''}`
        : 'No skills yet — the first one arrives when a repeated task earns it.';
      list.innerHTML = '';
      for (const s of skills) {
        const item = el('button', 'skills-item') as HTMLButtonElement;
        item.type = 'button';
        item.appendChild(el('span', 'skills-item-name', s.name));
        item.appendChild(el('span', 'skills-item-desc', s.error ? `⚠ ${s.error}` : s.description));
        if (!s.error) item.appendChild(el('span', 'skills-chip small', `placement: ${s.placement ?? 'transient'}`));
        if (!s.error) item.addEventListener('click', () => { void showBody(s); });
        list.appendChild(item);
      }
    },
    unmount() { root = null; },
  };
}

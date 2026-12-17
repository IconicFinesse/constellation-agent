import type { ModuleHostApi, ModuleStore } from 'ca:host';

// Skills (Phase 4 Step 4): the catalog page. The list comes from the
// core's skills index (front matter only); the body reader fetches
// one skill's full text and renders it as TEXT in a <pre> — skill
// content is agent-facing prose, never live markup in this page.

interface SkillEntry { id: string; name: string; description: string; error?: string }

function el(tag: string, cls: string, text?: string): HTMLElement {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export function createStore(host: ModuleHostApi): ModuleStore {
  let root: HTMLElement | null = null;

  async function showBody(id: string): Promise<void> {
    const body = root?.querySelector('[data-role="body"]');
    if (!body) return;
    body.textContent = 'Reading…';
    try {
      const res = await host.api.get(`/api/skills/${encodeURIComponent(id)}`) as { skill: { body: string } };
      const pre = el('pre', 'skills-pre', res.skill.body);
      body.innerHTML = '';
      body.appendChild(pre);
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
        : 'No skills yet — the first one arrives when a repeated task earns it (Phase 4 Step 5).';
      list.innerHTML = '';
      for (const s of skills) {
        const item = el('button', 'skills-item') as HTMLButtonElement;
        item.type = 'button';
        item.appendChild(el('span', 'skills-item-name', s.name));
        item.appendChild(el('span', 'skills-item-desc', s.error ? `⚠ ${s.error}` : s.description));
        if (!s.error) item.addEventListener('click', () => { void showBody(s.id); });
        list.appendChild(item);
      }
    },
    unmount() { root = null; },
  };
}

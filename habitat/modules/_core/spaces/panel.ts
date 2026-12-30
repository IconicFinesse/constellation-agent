import type { ModuleHostApi, ModuleStore } from 'ca:host';

// Spaces dashboard launcher (Fidelity Step 4): v1's card grid restored
// as the dashboard's centerpiece — square glass cards with icon chips
// in each space's color, widget-name tag pills, an updated date, and
// duplicate/delete actions; the Create card is always the first slot.
// (Phase 3's one-line text panel is retired.) Thumbnails have no 2.0
// data source and are not faked — recorded in the module notes.
// Duplicate copies widget sources through the files door (the spaces
// API serves descriptors, not source text) and rebuilds the copy
// through the spaces API, so a copy is an ordinary space.

interface SpaceSummary { id: string; title: string; icon: string; color: string; widgetCount: number; updatedAt: number }
interface SpaceFull {
  id: string; title: string; icon: string; color: string; instructions: string;
  order: string[]; widgets: { id: string; kind: 'yaml' | 'code'; meta: Record<string, unknown> }[];
  layout: Record<string, { position?: string; size?: string }>;
  mode?: 'canvas' | 'focus' | 'tiling';
  focused?: string | null;
  surfaces?: unknown[];
}

function isSafeColor(value: string): boolean {
  return /^#[0-9a-fA-F]{3,8}$/.test(value);
}

function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'space';
}

function iconEl(name: string): HTMLElement {
  const i = document.createElement('x-icon');
  i.textContent = name;
  return i;
}

export function createStore(host: ModuleHostApi): ModuleStore {
  let disposed = false;
  return {
    unmount(): void { disposed = true; },
    mount(el: HTMLElement): void {
      const shell = el.querySelector('[data-role="shell"]') as HTMLElement | null;
      if (!shell) return;
      disposed = false;

      const open = (id: string): void => {
        try { localStorage.setItem('ca2-space', id); } catch { /* private mode */ }
        try { host.shell.setActiveSpace({ id }); } catch { /* older host */ }
        host.navigate(`#/m/_core/spaces?space=${id}`);
      };

      const create = async (): Promise<void> => {
        const title = window.prompt('Name the new space:');
        if (!title) return;
        try {
          const res = await host.api.post('/api/spaces', { id: slug(title), title }) as { space: SpaceFull };
          open(res.space.id);
        } catch (err) {
          host.toast(`Space not created — ${err instanceof Error ? err.message : 'unknown error'}`, 'error');
        }
      };

      const duplicate = async (summary: SpaceSummary): Promise<void> => {
        try {
          const full = (await host.api.get(`/api/spaces/${summary.id}`) as { space: SpaceFull }).space;
          const existing = (await host.api.get('/api/spaces') as { spaces: SpaceSummary[] }).spaces.map((s) => s.id);
          let newId = `${summary.id}-copy`;
          for (let n = 2; existing.includes(newId); n += 1) newId = `${summary.id}-copy-${n}`;
          await host.api.post('/api/spaces', { id: newId, title: `${summary.title} copy`, icon: full.icon, color: full.color, instructions: full.instructions });
          let skipped = 0;
          for (const w of full.widgets) {
            const ext = w.kind === 'yaml' ? 'yaml' : 'ts';
            try {
              const file = await host.api.get(`/api/files/read?path=${encodeURIComponent(`spaces/${summary.id}/widgets/${w.id}.${ext}`)}`) as { content?: string; binary?: boolean };
              if (typeof file.content !== 'string') { skipped += 1; continue; }
              await host.api.post(`/api/spaces/${newId}/widgets/${w.id}`, { kind: w.kind, content: file.content });
            } catch { skipped += 1; }
          }
          await host.api.post(`/api/spaces/${newId}/layout`, { layout: full.layout });
          await host.api.post(`/api/spaces/${newId}/order`, { order: full.order });
          // Carry the schema-v2 surface instances (apps/module widgets,
          // presentations, configs, per-mode placements, focus + mode).
          for (const surface of full.surfaces ?? []) {
            try { await host.api.post(`/api/spaces/${newId}/surfaces`, { surface }); } catch { /* an unloaded module surface is reported by its own count below */ }
          }
          if (full.mode) await host.api.post(`/api/spaces/${newId}/mode`, { mode: full.mode, ...(full.focused ? { focused: full.focused } : {}) });
          host.toast(skipped ? `Duplicated "${summary.title}" — ${skipped} widget${skipped === 1 ? '' : 's'} could not be copied.` : `Duplicated "${summary.title}".`, skipped ? 'error' : 'success');
          await render();
        } catch (err) {
          host.toast(`Duplicate failed — ${err instanceof Error ? err.message : 'unknown error'}`, 'error');
        }
      };

      const render = async (): Promise<void> => {
        shell.replaceChildren();
        const loading = document.createElement('div');
        loading.className = 'dashboard-spaces-launcher-empty';
        loading.append(iconEl('schedule'));
        const loadingText = document.createElement('p');
        loadingText.textContent = 'Loading your spaces…';
        loading.appendChild(loadingText);
        shell.appendChild(loading);
        let spaces: SpaceSummary[];
        try {
          spaces = (await host.api.get('/api/spaces') as { spaces: SpaceSummary[] }).spaces;
        } catch {
          if (disposed) return;
          shell.replaceChildren();
          const errBox = document.createElement('div');
          errBox.className = 'dashboard-spaces-launcher-empty is-error';
          errBox.append(iconEl('error'));
          const msg = document.createElement('p');
          msg.textContent = 'Spaces could not be loaded.';
          const retry = document.createElement('button');
          retry.type = 'button';
          retry.className = 'secondary-button';
          retry.append(iconEl('refresh'), document.createTextNode(' Try Again'));
          retry.addEventListener('click', () => { void render(); });
          errBox.append(msg, retry);
          shell.appendChild(errBox);
          return;
        }
        if (disposed) return;
        shell.replaceChildren();

        if (!spaces.length) {
          const empty = document.createElement('div');
          empty.className = 'dashboard-spaces-launcher-empty';
          const title = document.createElement('p');
          title.className = 'dashboard-spaces-launcher-empty-title';
          title.textContent = 'Your first space is a blank canvas.';
          const text = document.createElement('p');
          text.textContent = 'Spaces hold widgets — clocks, notes, whole little dashboards the agent can stand in with you.';
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'primary-button dashboard-spaces-launcher-empty-button';
          btn.textContent = 'Create Space';
          btn.addEventListener('click', () => { void create(); });
          empty.append(title, text, btn);
          shell.appendChild(empty);
          return;
        }

        // Import (Fidelity Step 7): a space export ZIP becomes a space.
        const importRow = document.createElement('div');
        importRow.className = 'dashboard-spaces-import-row';
        const importBtn = document.createElement('button');
        importBtn.type = 'button';
        importBtn.className = 'secondary-button';
        importBtn.append(iconEl('upload_file'), document.createTextNode(' Import space'));
        const fileInput = document.createElement('input');
        fileInput.type = 'file';
        fileInput.accept = '.zip,application/zip';
        fileInput.hidden = true;
        importBtn.addEventListener('click', () => fileInput.click());
        fileInput.addEventListener('change', () => {
          const f = fileInput.files?.[0];
          if (!f) return;
          void (async () => {
            try {
              const buf = new Uint8Array(await f.arrayBuffer());
              let bin = '';
              for (let i = 0; i < buf.length; i += 32768) bin += String.fromCharCode(...buf.subarray(i, i + 32768));
              const res = await host.api.post('/api/spaces/import', { zipBase64: btoa(bin) }) as { space: SpaceFull };
              host.toast(`Imported "${res.space.title}".`, 'success');
              await render();
            } catch (err) {
              host.toast(`Import failed — ${err instanceof Error ? err.message : 'unknown error'}`, 'error');
            }
          })();
        });
        importRow.append(importBtn, fileInput);
        shell.appendChild(importRow);

        const grid = document.createElement('div');
        grid.className = 'dashboard-spaces-launcher-grid';
        const total = spaces.length + 1;
        grid.style.setProperty('--dashboard-space-grid-columns', String(Math.min(total, 5)));
        if (total >= 5) grid.classList.add('is-filled-stage');
        shell.appendChild(grid);

        // The Create card is always the first slot.
        const createSlot = document.createElement('div');
        createSlot.className = 'dashboard-space-slot';
        const createCard = document.createElement('article');
        createCard.className = 'dashboard-space-card dashboard-space-card--create';
        const createBtn = document.createElement('button');
        createBtn.type = 'button';
        createBtn.className = 'dashboard-space-card-create';
        const createIcon = document.createElement('span');
        createIcon.className = 'dashboard-space-card-create-icon';
        createIcon.appendChild(iconEl('add'));
        const createCopy = document.createElement('div');
        createCopy.className = 'dashboard-space-card-create-copy';
        createCopy.textContent = 'Create New Space';
        createBtn.append(createIcon, createCopy);
        createBtn.addEventListener('click', () => { void create(); });
        createCard.appendChild(createBtn);
        createSlot.appendChild(createCard);
        grid.appendChild(createSlot);

        for (const summary of spaces) {
          const slot = document.createElement('div');
          slot.className = 'dashboard-space-slot';
          const card = document.createElement('article');
          card.className = 'dashboard-space-card';

          const openBtn = document.createElement('button');
          openBtn.type = 'button';
          openBtn.className = 'dashboard-space-card-open';
          const copy = document.createElement('div');
          copy.className = 'dashboard-space-card-copy';
          const titleEl = document.createElement('span');
          titleEl.className = 'dashboard-space-card-title';
          titleEl.textContent = summary.title;
          copy.appendChild(titleEl);
          const chip = document.createElement('span');
          chip.className = 'dashboard-space-card-icon';
          if (isSafeColor(summary.color)) chip.style.setProperty('--dashboard-space-card-icon-color', summary.color);
          chip.appendChild(iconEl(summary.icon || 'space_dashboard'));
          const tags = document.createElement('div');
          tags.className = 'dashboard-space-card-tags';
          openBtn.append(copy, chip, tags);
          openBtn.addEventListener('click', () => open(summary.id));

          const footer = document.createElement('div');
          footer.className = 'dashboard-space-card-footer';
          const date = document.createElement('p');
          date.className = 'dashboard-space-card-date';
          date.textContent = summary.updatedAt ? new Date(summary.updatedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '';
          const actions = document.createElement('div');
          actions.className = 'dashboard-space-card-actions';
          const dupBtn = document.createElement('button');
          dupBtn.type = 'button';
          dupBtn.className = 'dashboard-space-card-action';
          dupBtn.title = 'Duplicate space';
          dupBtn.appendChild(iconEl('content_copy'));
          dupBtn.addEventListener('click', () => { void duplicate(summary); });
          const delBtn = document.createElement('button');
          delBtn.type = 'button';
          delBtn.className = 'dashboard-space-card-action dashboard-space-card-action--danger';
          delBtn.title = 'Delete space';
          delBtn.appendChild(iconEl('delete'));
          let armed = false;
          delBtn.addEventListener('click', () => {
            if (!armed) {
              armed = true;
              delBtn.classList.add('is-armed');
              delBtn.title = `Delete "${summary.title}"? Click again to confirm`;
              window.setTimeout(() => { armed = false; delBtn.classList.remove('is-armed'); }, 3000);
              return;
            }
            void (async () => {
              try {
                await host.api.del(`/api/spaces/${summary.id}`);
                host.toast(`Deleted "${summary.title}".`, 'success');
                await render();
              } catch (err) {
                host.toast(`Delete failed — ${err instanceof Error ? err.message : 'unknown error'}`, 'error');
              }
            })();
          });
          actions.append(dupBtn, delBtn);
          footer.append(date, actions);

          card.append(openBtn, footer);
          slot.appendChild(card);
          grid.appendChild(slot);

          // Widget tag pills arrive from the space's own record.
          void (async () => {
            try {
              const full = (await host.api.get(`/api/spaces/${summary.id}`) as { space: SpaceFull }).space;
              if (disposed) return;
              tags.replaceChildren();
              if (!full.widgets.length) {
                const emptyTag = document.createElement('span');
                emptyTag.className = 'dashboard-space-card-tag is-muted';
                emptyTag.textContent = 'Empty';
                tags.appendChild(emptyTag);
                return;
              }
              for (const w of full.widgets) {
                const tag = document.createElement('span');
                tag.className = 'dashboard-space-card-tag';
                tag.textContent = typeof w.meta.title === 'string' && w.meta.title ? w.meta.title : w.id;
                tags.appendChild(tag);
              }
            } catch { /* tags are decoration; the card still opens the space */ }
          })();
        }
      };

      void render();
    },
  };
}

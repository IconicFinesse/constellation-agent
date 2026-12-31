import type { ModuleHostApi } from 'ca:host';

// In-app dialogs for the Spaces launcher and + New Space button (0.120.0).
// Native window.prompt() and click() on a hidden file input were silent in
// embedded browser dogfood, making the primary actions look dead; every
// action now opens a real modal with fields, inline errors and a visible
// file chooser.

export interface CreatedSpace { id: string; title: string }

export function slugTitle(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'space';
}

function buildDialog(titleText: string, descText: string, id: string): {
  back: HTMLElement;
  card: HTMLElement;
  close: (restoreFocus?: boolean) => void;
} {
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const back = document.createElement('div');
  back.className = 'spaces-dialog-back';
  const card = document.createElement('section');
  card.className = 'spaces-dialog';
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-modal', 'true');
  card.setAttribute('aria-labelledby', id);
  const title = document.createElement('h2');
  title.className = 'spaces-dialog-title';
  title.id = id;
  title.textContent = titleText;
  const desc = document.createElement('p');
  desc.className = 'spaces-dialog-desc';
  desc.textContent = descText;
  card.append(title, desc);
  back.appendChild(card);
  document.body.appendChild(back);

  const close = (restoreFocus = true): void => {
    if (!back.isConnected) return;
    back.remove();
    document.removeEventListener('keydown', onKey, true);
    if (restoreFocus) previousFocus?.focus?.({ preventScroll: true });
  };
  const onKey = (ev: KeyboardEvent): void => {
    if (ev.key === 'Escape') { ev.preventDefault(); close(); return; }
    if (ev.key !== 'Tab') return;
    const focusables = [...card.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])')]
      .filter((el) => !el.hidden && !(el as HTMLButtonElement).disabled);
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (ev.shiftKey && document.activeElement === first) { ev.preventDefault(); last.focus(); }
    else if (!ev.shiftKey && document.activeElement === last) { ev.preventDefault(); first.focus(); }
  };
  document.addEventListener('keydown', onKey, true);
  back.addEventListener('pointerdown', (ev) => {
    if (ev.target === back) close();
  });
  return { back, card, close };
}

function addActions(card: HTMLElement, cancelLabel: string, confirmLabel: string): {
  actions: HTMLElement;
  cancel: HTMLButtonElement;
  confirm: HTMLButtonElement;
  error: HTMLElement;
} {
  const error = document.createElement('p');
  error.className = 'spaces-dialog-error';
  error.hidden = true;
  error.setAttribute('role', 'alert');
  const actions = document.createElement('div');
  actions.className = 'spaces-dialog-actions';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'spaces-dialog-btn';
  cancel.textContent = cancelLabel;
  const confirm = document.createElement('button');
  confirm.type = 'button';
  confirm.className = 'spaces-dialog-btn is-primary';
  confirm.textContent = confirmLabel;
  confirm.disabled = true;
  actions.append(cancel, confirm);
  card.append(error, actions);
  return { actions, cancel, confirm, error };
}

export function openCreateSpaceDialog(host: ModuleHostApi, onCreated?: (space: CreatedSpace) => void): void {
  const { card, close } = buildDialog(
    'Create a new space',
    'Give it a name. You can change its icon, layout and widgets once it opens.',
    'spaces-create-dialog-title',
  );
  const field = document.createElement('label');
  field.className = 'spaces-dialog-field';
  const label = document.createElement('span');
  label.textContent = 'Space name';
  const input = document.createElement('input');
  input.type = 'text';
  input.id = 'spaces-create-name';
  input.maxLength = 80;
  input.placeholder = 'e.g. Retro Arcade';
  input.autocomplete = 'off';
  field.append(label, input);
  card.appendChild(field);
  const { cancel, confirm, error } = addActions(card, 'Cancel', 'Create space');
  const slugNote = document.createElement('p');
  slugNote.className = 'spaces-dialog-hint';
  slugNote.textContent = '—';
  field.appendChild(slugNote);
  const sync = (): void => {
    const title = input.value.trim();
    confirm.disabled = !title;
    slugNote.textContent = title ? `Opens as “${slugTitle(title)}”` : '—';
    error.hidden = true;
  };
  input.addEventListener('input', sync);
  cancel.addEventListener('click', () => close());
  confirm.addEventListener('click', () => {
    const title = input.value.trim();
    if (!title || confirm.disabled) return;
    confirm.disabled = true;
    error.hidden = true;
    void (async () => {
      try {
        const res = await host.api.post('/api/spaces', { id: slugTitle(title), title }) as { space: CreatedSpace };
        close(false);
        onCreated?.(res.space);
      } catch (err) {
        error.textContent = `Space not created — ${err instanceof Error ? err.message : 'unknown error'}`;
        error.hidden = false;
        confirm.disabled = false;
        input.focus();
      }
    })();
  });
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') { ev.preventDefault(); confirm.click(); }
  });
  sync();
  input.focus();
}

function readFileBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('The file could not be read.'));
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== 'string') { reject(new Error('The file could not be read.')); return; }
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.readAsDataURL(file);
  });
}

export function openImportSpaceDialog(host: ModuleHostApi, onImported?: (space: CreatedSpace) => void): void {
  const { card, close } = buildDialog(
    'Import a space',
    'Choose a space export (.zip). Importing creates a new space; existing spaces are not changed.',
    'spaces-import-dialog-title',
  );
  const field = document.createElement('label');
  field.className = 'spaces-dialog-field';
  const label = document.createElement('span');
  label.textContent = 'Space export file';
  const fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.id = 'spaces-import-file';
  fileInput.accept = '.zip,application/zip';
  fileInput.className = 'spaces-dialog-file';
  const chosen = document.createElement('span');
  chosen.className = 'spaces-dialog-hint';
  chosen.textContent = 'No file chosen.';
  field.append(label, fileInput, chosen);
  card.appendChild(field);
  const { cancel, confirm, error } = addActions(card, 'Cancel', 'Import space');
  cancel.addEventListener('click', () => close());
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0] ?? null;
    chosen.textContent = file ? `${file.name} (${Math.max(1, Math.round(file.size / 1024))} KB)` : 'No file chosen.';
    confirm.disabled = !file;
    error.hidden = true;
  });
  confirm.addEventListener('click', () => {
    const file = fileInput.files?.[0];
    if (!file || confirm.disabled) return;
    confirm.disabled = true;
    error.hidden = true;
    void (async () => {
      try {
        const zipBase64 = await readFileBase64(file);
        const res = await host.api.post('/api/spaces/import', { zipBase64 }) as { space: CreatedSpace };
        close(false);
        onImported?.(res.space);
      } catch (err) {
        error.textContent = `Import failed — ${err instanceof Error ? err.message : 'unknown error'}`;
        error.hidden = false;
        confirm.disabled = false;
      }
    })();
  });
  fileInput.focus();
}

export function openNoteWidgetDialog(onSave: (title: string, body: string) => void): void {
  const { card, close } = buildDialog(
    'Add a note widget',
    'The note renders as markdown on this Space. You can edit or remove it later.',
    'spaces-note-dialog-title',
  );
  const titleField = document.createElement('label');
  titleField.className = 'spaces-dialog-field';
  const titleLabel = document.createElement('span');
  titleLabel.textContent = 'Widget title';
  const titleInput = document.createElement('input');
  titleInput.type = 'text';
  titleInput.id = 'spaces-note-title';
  titleInput.maxLength = 80;
  titleInput.placeholder = 'e.g. Quick note';
  titleInput.value = 'Quick note';
  titleField.append(titleLabel, titleInput);
  const bodyField = document.createElement('label');
  bodyField.className = 'spaces-dialog-field';
  const bodyLabel = document.createElement('span');
  bodyLabel.textContent = 'Note text (markdown)';
  const bodyInput = document.createElement('textarea');
  bodyInput.id = 'spaces-note-body';
  bodyInput.rows = 4;
  bodyInput.placeholder = 'Write a short note…';
  bodyInput.className = 'spaces-dialog-textarea';
  bodyField.append(bodyLabel, bodyInput);
  card.append(titleField, bodyField);
  const { cancel, confirm } = addActions(card, 'Cancel', 'Add note');
  const sync = (): void => { confirm.disabled = !titleInput.value.trim(); };
  titleInput.addEventListener('input', sync);
  cancel.addEventListener('click', () => close());
  confirm.addEventListener('click', () => {
    const title = titleInput.value.trim();
    if (!title) return;
    const body = bodyInput.value;
    close(false);
    onSave(title, body);
  });
  sync();
  titleInput.focus();
  titleInput.select();
}

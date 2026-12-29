import type { ModuleHostApi, ModuleStore } from 'ca:host';

// The agent module's store — the chat surface AND the floating citizen
// (Fidelity Pass Step 3, restoring v1's onscreen_agent). One store, two
// mounts: the routed view (the full chat page) and the citizen mount (the
// avatar + compact/full floating presence, in citizen.html). The
// discipline is unchanged since Phase 2B: the stream is a preview; the
// session record is the truth; settled state wins. Tool events read the
// backend's TYPED fields (tool / status / approved) — never the old
// name/ok/decision names.

interface ChatEvent { type: string; sessionId?: string; text?: string; tool?: string; callId?: string; status?: string; approved?: boolean; error?: string; outcome?: string; argsSummary?: string; args?: string; output?: string; durationMs?: number }
interface AttachmentRef { name: string; path: string; size: number }
interface ChatMsg {
  role: string; content: string;
  tool_calls?: { id: string; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
  attachments?: AttachmentRef[];
  imageRef?: { path: string; mime: string };
  reasoning?: string;
}
interface Hold { callId: string; name: string; args: Record<string, unknown>; reason?: string }

const HELMET_URL = '/static/helmet.webp';
const SESSION_KEY = 'ca2-agent-session';
const PRESENCE_KEY = 'ca2-agent-presence';

function el(tag: string, cls: string, text?: string): HTMLElement {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function icon(name: string): HTMLElement {
  const i = document.createElement('x-icon');
  i.textContent = name;
  return i;
}

function parseSse(buffer: string, emit: (evt: ChatEvent) => void): string {
  let rest = buffer;
  for (;;) {
    const idx = rest.indexOf('\n\n');
    if (idx === -1) return rest;
    const raw = rest.slice(0, idx);
    rest = rest.slice(idx + 2);
    const line = raw.split('\n').find((l) => l.startsWith('data: '));
    if (!line) continue;
    try { emit(JSON.parse(line.slice(6)) as ChatEvent); } catch { /* malformed frame: skip */ }
  }
}

function argSummary(args: Record<string, unknown> | string): string {
  try {
    const a = typeof args === 'string' ? (JSON.parse(args) as Record<string, unknown>) : args;
    for (const k of ['path', 'file', 'query', 'name', 'url', 'command']) {
      if (typeof a[k] === 'string' && a[k]) return String(a[k]);
    }
    const first = Object.values(a).find((v) => typeof v === 'string');
    return first ? String(first) : '';
  } catch { return ''; }
}

function parseArgs(text: string): Record<string, unknown> {
  try { const v = JSON.parse(text) as unknown; return typeof v === 'object' && v ? (v as Record<string, unknown>) : {}; } catch { return {}; }
}

/* ---------------- the execution card (v1 agent-thread) ---------------- */

/** Settled result previews (0.93.0): a full tool result dumped into the
 *  <pre> could be megabytes. Cap it and name what's missing — the session
 *  record keeps the whole output. */
const RESULT_PREVIEW_CHARS = 4_000;
function capResultPreview(text: string): string {
  if (text.length <= RESULT_PREVIEW_CHARS) return text;
  return `${text.slice(0, RESULT_PREVIEW_CHARS)}\n… ${text.length - RESULT_PREVIEW_CHARS} more chars (full output in the session record)`;
}

/** Session usage (0.93.0): the footer's truth line, from
 *  /api/sessions/:id/usage — model · 42k/512k ctx (8%) · cache 87% · 1.2 s */
interface SessionUsage {
  model?: string;
  contextWindow?: number;
  lastTokens?: number | null;
  lastCall?: { ttftMs?: number | null; generationMs?: number | null; promptTokens?: number | null; cachedTokens?: number | null; completionTokens?: number | null } | null;
}

/** Slash commands (0.101.0): the catalog GET /api/commands serves — same
 *  shape as the backend's CommandSpec. `kind` says how the window runs it:
 *  turn (an engine turn via /api/chat with `command`), server (a backend
 *  action on the session), client (handled here). */
interface CommandSpec {
  name: string;
  args?: string;
  summary: string;
  kind: 'turn' | 'client' | 'server';
  module?: string;
}

/** The palette's fallback if GET /api/commands fails — the server's
 *  catalog is the source of truth; this list only keeps the palette alive. */
const FALLBACK_COMMANDS: CommandSpec[] = [
  { name: 'nudge', summary: 'Continue from where the model left off — no new message.', kind: 'turn' },
  { name: 'retry', summary: 'Send your last message again.', kind: 'client' },
  { name: 'stop', summary: 'Stop the turn that is running.', kind: 'client' },
  { name: 'new', summary: 'Start a new session.', kind: 'client' },
  { name: 'compact', summary: "Compact this session's history now.", kind: 'server' },
  { name: 'usage', summary: 'Context, cache and last call for this session.', kind: 'client' },
  { name: 'help', summary: 'List the available commands.', kind: 'client' },
];

/** Leading-slash parse (mirror of the backend's parseSlash): a command
 *  only when the text starts with '/' and a name follows. */
function parseCommandText(text: string): { name: string; rest: string } | null {
  const m = /^\/([A-Za-z][A-Za-z0-9_-]*)(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!m) return null;
  return { name: m[1].toLowerCase(), rest: (m[2] ?? '').trim() };
}

const COMMAND_KIND_LABEL: Record<CommandSpec['kind'], string> = {
  turn: 'starts a turn',
  server: 'backend action',
  client: 'window action',
};

function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}k`;
  return String(n);
}

function usageLine(u: SessionUsage, fallbackModel: string): string {
  const parts: string[] = [];
  if (u.model || fallbackModel) parts.push(u.model || fallbackModel);
  const c = u.lastCall ?? null;
  const prompt = typeof c?.promptTokens === 'number' ? c.promptTokens : null;
  const win = typeof u.contextWindow === 'number' ? u.contextWindow : 0;
  if (prompt !== null && win > 0) parts.push(`${fmtTokens(prompt)}/${fmtTokens(win)} ctx (${Math.round((prompt / win) * 100)}%)`);
  if (prompt !== null && prompt > 0 && typeof c?.cachedTokens === 'number') parts.push(`cache ${Math.round((c.cachedTokens / prompt) * 100)}%`);
  if (c && (typeof c.ttftMs === 'number' || typeof c.generationMs === 'number')) {
    parts.push(`${(((c.ttftMs ?? 0) + (c.generationMs ?? 0)) / 1000).toFixed(1)} s`);
  }
  return parts.join(' · ');
}

/** Reasoning capture (0.94.0): the model's thinking, collapsed above the
 *  answer. A <details> so it is one click away, never in the way. */
function thinkingBlock(text: string): HTMLElement {
  const details = el('details', 'thinking-block') as HTMLDetailsElement;
  const summary = el('summary', 'thinking-summary', 'Thinking');
  const body = el('div', 'thinking-text', text);
  details.append(summary, body);
  return details;
}

function executionCard(name: string, argsText: string, resultText: string | null, status: 'running' | 'ok' | 'error' | 'held', summaryHint?: string): HTMLElement {
  const card = el('div', `execution-card is-${status}`);
  card.dataset.tool = name;
  const head = el('button', 'execution-head') as HTMLButtonElement;
  head.type = 'button';
  const disc = el('span', 'execution-status');
  disc.appendChild(icon(status === 'ok' ? 'check' : status === 'error' ? 'close' : status === 'held' ? 'pause' : 'progress_activity'));
  const summary = summaryHint || argSummary(argsText);
  const title = el('span', 'execution-title', summary ? `${name} — ${summary}` : name);
  const chev = icon('expand_more');
  chev.classList.add('execution-chev');
  head.append(disc, title, chev);
  const panes = el('div', 'execution-panes hidden');
  const argsPane = el('div', 'execution-pane');
  argsPane.appendChild(el('div', 'execution-pane-label', 'Arguments'));
  const argsPre = el('pre', 'execution-pane-scroll');
  try { argsPre.textContent = JSON.stringify(JSON.parse(argsText), null, 2); } catch { argsPre.textContent = argsText || '(none)'; }
  argsPane.appendChild(argsPre);
  panes.appendChild(argsPane);
  if (resultText !== null) {
    const outPane = el('div', 'execution-pane');
    outPane.appendChild(el('div', 'execution-pane-label', status === 'error' ? 'Error' : 'Output'));
    const outPre = el('pre', `execution-pane-scroll ${status === 'error' ? 'is-error' : ''}`);
    outPre.textContent = capResultPreview(resultText);
    outPane.appendChild(outPre);
    panes.appendChild(outPane);
  }
  head.addEventListener('click', () => {
    panes.classList.toggle('hidden');
    card.classList.toggle('is-open');
  });
  card.append(head, panes);
  return card;
}

function setCardStatus(card: HTMLElement, status: 'ok' | 'error' | 'held', durationMs?: number): void {
  card.classList.remove('is-running', 'is-ok', 'is-error', 'is-held');
  card.classList.add(`is-${status}`);
  if (durationMs !== undefined) card.dataset.durationMs = String(durationMs);
  const disc = card.querySelector('.execution-status');
  if (disc) { disc.innerHTML = ''; disc.appendChild(icon(status === 'ok' ? 'check' : status === 'error' ? 'close' : 'pause')); }
  if (durationMs !== undefined) {
    const title = card.querySelector('.execution-title');
    if (title && !title.querySelector('.execution-duration')) {
      const d = el('span', 'execution-duration', ` · ${(durationMs / 1000).toFixed(1)}s`);
      title.appendChild(d);
    }
  }
  const group = card.closest('.tool-group') as HTMLElement | null;
  if (group) refreshToolGroup(group);
}

/** The Output pane, live (0.99.0): the dispatch event carries the outcome
 *  text, so a card is complete the moment the call settles — no waiting
 *  for the final answer to re-render history. */
function setCardOutput(card: HTMLElement, output: string | undefined, status: string): void {
  if (typeof output !== 'string') return;
  const panes = card.querySelector('.execution-panes');
  if (!panes || panes.querySelector('.execution-output-pane')) return;
  const failed = status === 'error' || status === 'timeout';
  const outPane = el('div', 'execution-pane execution-output-pane');
  outPane.appendChild(el('div', 'execution-pane-label', failed ? 'Error' : 'Output'));
  const pre = el('pre', `execution-pane-scroll${failed ? ' is-error' : ''}`);
  pre.textContent = capResultPreview(output);
  outPane.appendChild(pre);
  panes.appendChild(outPane);
}

/* ---------------- tool-call groups (2026-12-27) ----------------
 * A step that fires several tool calls in a row used to stack one card
 * per call and stretch the thread. Two or more calls now fold into one
 * row — "4 tool calls — file_list ×3, file_read" — that expands to the
 * individual cards; a lone call stays a plain card. */

function toolRunSummary(cards: HTMLElement[]): { names: string; errors: number; running: number; held: number; ms: number; msKnown: boolean } {
  const counts = new Map<string, number>();
  let errors = 0;
  let running = 0;
  let held = 0;
  let ms = 0;
  let known = 0;
  for (const c of cards) {
    const n = c.dataset.tool ?? 'tool';
    counts.set(n, (counts.get(n) ?? 0) + 1);
    if (c.classList.contains('is-error')) errors++;
    else if (c.classList.contains('is-running')) running++;
    else if (c.classList.contains('is-held')) held++;
    const d = Number(c.dataset.durationMs);
    if (c.dataset.durationMs !== undefined && Number.isFinite(d)) { ms += d; known++; }
  }
  const names = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([n, k]) => (k > 1 ? `${n} ×${k}` : n))
    .join(', ');
  return { names, errors, running, held, ms, msKnown: known === cards.length };
}

function refreshToolGroup(group: HTMLElement): void {
  const body = group.querySelector(':scope > .tool-group-body');
  if (!body) return;
  const cards = Array.from(body.querySelectorAll(':scope > .execution-card')) as HTMLElement[];
  if (!cards.length) return;
  const s = toolRunSummary(cards);
  const st = s.running > 0 ? 'running' : s.errors > 0 ? 'error' : s.held > 0 ? 'held' : 'ok';
  group.classList.remove('is-running', 'is-ok', 'is-error', 'is-held');
  group.classList.add(`is-${st}`);
  const disc = group.querySelector(':scope > .tool-group-head .execution-status');
  if (disc) {
    disc.innerHTML = '';
    disc.appendChild(icon(st === 'ok' ? 'check' : st === 'error' ? 'close' : st === 'held' ? 'pause' : 'progress_activity'));
  }
  const title = group.querySelector(':scope > .tool-group-head .execution-title');
  if (title) {
    const bits = [`${cards.length} tool calls — ${s.names}`];
    if (s.errors) bits.push(`${s.errors} failed`);
    if (s.msKnown && s.ms > 0) bits.push(`${(s.ms / 1000).toFixed(1)}s`);
    title.textContent = bits.join(' · ');
  }
}

function buildToolGroup(open: boolean): HTMLElement {
  const group = el('div', 'execution-card tool-group is-ok');
  const head = el('button', 'execution-head tool-group-head') as HTMLButtonElement;
  head.type = 'button';
  const disc = el('span', 'execution-status');
  disc.appendChild(icon('expand_more'));
  const title = el('span', 'execution-title', 'tool calls');
  const chev = icon('expand_more');
  chev.classList.add('execution-chev');
  head.append(disc, title, chev);
  const body = el('div', 'tool-group-body');
  if (!open) body.classList.add('hidden');
  else group.classList.add('is-open');
  head.addEventListener('click', () => {
    body.classList.toggle('hidden');
    group.classList.toggle('is-open');
  });
  group.append(head, body);
  return group;
}

function addToToolGroup(group: HTMLElement, card: HTMLElement): void {
  const body = group.querySelector(':scope > .tool-group-body');
  if (body) body.appendChild(card);
  refreshToolGroup(group);
}

/* ---------------- message rows ---------------- */

function avatarAccessory(role: string, grouped: boolean): HTMLElement {
  const acc = el('div', 'message-accessory');
  if (grouped) { acc.appendChild(el('div', 'message-avatar-spacer')); return acc; }
  if (role === 'assistant') {
    const wrap = el('div', 'message-avatar message-avatar-agent');
    const img = document.createElement('img');
    img.src = HELMET_URL;
    img.alt = '';
    wrap.appendChild(img);
    acc.appendChild(wrap);
  } else {
    const wrap = el('div', 'message-avatar message-avatar-user');
    wrap.appendChild(icon('person'));
    acc.appendChild(wrap);
  }
  return acc;
}

const IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.webp'];
function isImageName(name: string): boolean {
  const lower = name.toLowerCase();
  return IMAGE_EXTS.some((ext) => lower.endsWith(ext));
}

/** An image from the layered files, shown in the thread (0.85.0):
 *  the /api/image route serves it behind the login cookie, which
 *  the browser's <img> carries on its own. Click opens the full
 *  image in a new tab. */
function chatImage(path: string): HTMLImageElement {
  const src = '/api/image/' + path.split('/').map(encodeURIComponent).join('/');
  const img = document.createElement('img');
  img.className = 'chat-image';
  img.src = src;
  img.alt = '';
  img.loading = 'lazy';
  img.title = 'Open full size';
  img.addEventListener('click', () => window.open(src, '_blank'));
  return img;
}

function attachmentCards(atts: AttachmentRef[]): HTMLElement {
  const row = el('div', 'message-attachments');
  for (const a of atts) {
    const card = el('div', 'message-attachment');
    card.appendChild(icon('attach_file'));
    const meta = el('div', 'message-attachment-meta');
    meta.appendChild(el('div', 'message-attachment-name', a.name));
    meta.appendChild(el('div', 'message-attachment-size', a.size >= 1024 ? `${(a.size / 1024).toFixed(1)} KB` : `${a.size} B`));
    card.appendChild(meta);
    row.appendChild(card);
    if (isImageName(a.name)) row.appendChild(chatImage(a.path));
  }
  return row;
}

/* ============================ the surface ============================ */

interface SurfaceEls {
  root: HTMLElement;
  thread: HTMLElement;
  scroll: HTMLElement;
  input: HTMLTextAreaElement;
  sendBtn: HTMLButtonElement;
  select: HTMLSelectElement | null;
  holdbar: HTMLElement;
  attachrow: HTMLElement;
  fileInput: HTMLInputElement;
  footer: HTMLElement | null;
}

class ChatSurface {
  private currentId: string | null = null;
  private sending = false;
  private abortCtl: AbortController | null = null;
  private queue: { text: string; files: File[] }[] = [];
  private pendingFiles: File[] = [];
  private lastAssistantText = '';
  /** 0.91.0: the text of the last message the user sent — the error
   *  box's Retry button re-sends it. */
  private lastUserText = '';
  /** Slash commands (0.101.0): the catalog from GET /api/commands (the
   *  fallback list until the fetch lands, or if it fails). */
  private commands: CommandSpec[] = FALLBACK_COMMANDS;
  /** History length of the loaded session — /nudge needs something to
   *  continue (0 = empty session). */
  private historyCount = 0;
  onSettled: (() => void) | null = null;

  constructor(private host: ModuleHostApi, private els: SurfaceEls) {
    try { this.currentId = localStorage.getItem(SESSION_KEY); } catch { /* private mode */ }
  }

  get sessionId(): string | null { return this.currentId; }
  get busy(): boolean { return this.sending; }
  get latestReply(): string { return this.lastAssistantText; }
  get catalog(): CommandSpec[] { return this.commands; }

  private setSession(id: string | null): void {
    this.currentId = id;
    try {
      if (id) localStorage.setItem(SESSION_KEY, id);
      else localStorage.removeItem(SESSION_KEY);
    } catch { /* private mode */ }
  }

  async init(): Promise<void> {
    const { input, sendBtn, select, fileInput } = this.els;
    // Slash commands (0.101.0): catalog + composer palette. The palette's
    // key listener attaches BEFORE the Enter-to-send listener below so
    // Enter accepts a palette row instead of sending a half-typed command.
    void this.loadCommands();
    attachCommandPalette(this, input);
    sendBtn.addEventListener('click', () => {
      if (this.sending) { this.abortCtl?.abort(); return; }
      void this.sendFromComposer();
    });
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); void this.sendFromComposer(); }
    });
    this.els.root.querySelector('#agent-new')?.addEventListener('click', () => {
      if (this.sending) return;
      this.setSession(null);
      if (select) select.value = '';
      this.showEmpty();
      void this.renderFooter();
      input.focus();
    });
    select?.addEventListener('change', () => {
      if (this.sending || !select) return;
      this.setSession(select.value || null);
      if (this.currentId) void this.renderHistory(this.currentId);
      else this.showEmpty();
    });
    this.els.root.querySelector('#agent-attach')?.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', () => {
      if (fileInput.files) this.addFiles([...fileInput.files]);
      fileInput.value = '';
    });
    const dropZone = this.els.scroll;
    dropZone.addEventListener('dragover', (ev) => { ev.preventDefault(); this.els.root.classList.add('is-drag-active'); });
    dropZone.addEventListener('dragleave', () => this.els.root.classList.remove('is-drag-active'));
    dropZone.addEventListener('drop', (ev) => {
      ev.preventDefault();
      this.els.root.classList.remove('is-drag-active');
      if (ev.dataTransfer?.files) this.addFiles([...ev.dataTransfer.files]);
    });
    // Paste (0.85.1): screenshots and copied files land in the
    // pending row like attach-button picks — no file dialog. Only
    // a paste carrying files is intercepted; text pastes untouched.
    this.els.input.addEventListener('paste', (ev) => {
      const files = [...(ev.clipboardData?.files ?? [])];
      if (!files.length) return;
      ev.preventDefault();
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      this.addFiles(files.map((f, i) => {
        if (f.name && !/^image\.(png|jpe?g|webp|gif)$/i.test(f.name)) return f;
        const ext = (f.type.split('/')[1] ?? 'png').replace('jpeg', 'jpg');
        return new File([f], `pasted-${stamp}${files.length > 1 ? `-${i + 1}` : ''}.${ext}`, { type: f.type });
      }));
    });
    await this.refreshSessions();
    if (this.currentId) await this.renderHistory(this.currentId);
    else this.showEmpty();
    await this.renderFooter();
  }

  private showEmpty(): void {
    this.els.thread.innerHTML = '';
    this.els.thread.appendChild(el('div', 'empty', 'Send a message to start the onscreen agent thread.'));
    // A new/empty session has no reply (0.99.4): the compact bubble read
    // this leftover text and showed the previous session's answer.
    this.lastAssistantText = '';
    this.historyCount = 0;
  }

  /* ---------- slash commands (0.101.0) ---------- */

  private async loadCommands(): Promise<void> {
    try {
      const { commands } = await this.host.api.get<{ commands: CommandSpec[] }>('/api/commands');
      if (Array.isArray(commands) && commands.length) this.commands = commands;
    } catch { /* the fallback list stays — the palette never dies silently */ }
  }

  /** A command notice in the thread (0.101.0): the answer to /help,
   *  /usage, /compact and unknown commands. Never enters history. */
  private addCommandNote(text: string): void {
    this.els.thread.querySelector('.empty')?.remove();
    const note = el('div', 'command-note');
    note.textContent = text;
    this.els.thread.appendChild(note);
    this.els.scroll.scrollTop = this.els.scroll.scrollHeight;
  }

  /** Slash commands (0.101.0): ONE entry point for every mount — the
   *  palette's Enter/click, the routed composer and the citizen pill all
   *  ride send(), which lands here when the text starts with '/'. Returns
   *  true when the text was handled as a command (never sent as ordinary
   *  text); false leaves it as normal text. */
  async handleSlash(raw: string): Promise<boolean> {
    const parsed = parseCommandText(raw);
    if (!parsed) return false;
    const spec = this.commands.find((c) => c.name === parsed.name);
    if (!spec) {
      this.addCommandNote(`unknown command /${parsed.name} — /help lists the commands`);
      return true;
    }
    if (parsed.rest) {
      this.addCommandNote(`/${spec.name} takes no arguments`);
      return true;
    }
    if (spec.name === 'help') {
      this.addCommandNote(['Commands', ...this.commands.map((c) => `/${c.name}${c.args ? ` ${c.args}` : ''} — ${c.summary}`)].join('\n'));
      return true;
    }
    if (spec.name === 'stop') {
      if (this.abortCtl) { this.abortCtl.abort(); this.addCommandNote('stopping the running turn'); }
      else this.addCommandNote('nothing is running');
      return true;
    }
    if (spec.name === 'new') {
      if (this.sending) { this.addCommandNote('a turn is running — /stop it first'); return true; }
      this.setSession(null);
      if (this.els.select) this.els.select.value = '';
      this.showEmpty();
      void this.renderFooter();
      this.addCommandNote('started a new session');
      this.els.input.focus();
      return true;
    }
    if (spec.name === 'retry') {
      if (this.sending) { this.addCommandNote('a turn is running — wait for it or /stop it'); return true; }
      if (!this.lastUserText) { this.addCommandNote('no previous message to retry'); return true; }
      void this.send(this.lastUserText);
      return true;
    }
    if (spec.name === 'usage') {
      if (!this.currentId) { this.addCommandNote('no session yet — send a message first'); return true; }
      const sid = this.currentId;
      const usage = await this.host.api.get<SessionUsage>(`/api/sessions/${encodeURIComponent(sid)}/usage`).catch(() => null);
      if (!usage) { this.addCommandNote("could not read this session's usage"); return true; }
      let model = '';
      try { model = (await this.host.api.get<{ model: string }>('/api/admin/provider')).model; } catch { /* fallback */ }
      this.addCommandNote(usageLine(usage, model) || 'no calls recorded for this session yet');
      return true;
    }
    if (spec.name === 'compact') {
      if (this.sending) { this.addCommandNote('a turn is running — /stop it first, then /compact'); return true; }
      if (!this.currentId) { this.addCommandNote('no session yet — nothing to compact'); return true; }
      const sid = this.currentId;
      try {
        const r = await this.host.api.post<{ ok: boolean; changed: boolean; note?: string; error?: string }>(`/api/sessions/${encodeURIComponent(sid)}/compact`, {});
        this.addCommandNote(r.ok ? (r.note ?? 'compacted') : `compact failed: ${r.error ?? 'unknown error'}`);
        if (r.ok && r.changed) void this.renderFooter();
      } catch (err) {
        this.addCommandNote(`compact failed: ${err instanceof Error ? err.message : 'request failed'}`);
      }
      return true;
    }
    if (spec.kind === 'turn') {
      if (this.sending) { this.addCommandNote('a turn is already running — /stop it first or wait'); return true; }
      if (spec.name === 'nudge' && (!this.currentId || this.historyCount === 0)) {
        this.addCommandNote('nothing to nudge yet — send a message first');
        return true;
      }
      await this.send(`/${spec.name}`, [], spec.name);
      return true;
    }
    this.addCommandNote(`/${spec.name} is not handled by this window build`);
    return true;
  }

  /* ---------- attachments ---------- */

  private addFiles(files: File[]): void {
    this.pendingFiles.push(...files);
    this.renderAttachRow();
  }

  private renderAttachRow(): void {
    const row = this.els.attachrow;
    row.innerHTML = '';
    row.classList.toggle('hidden', this.pendingFiles.length === 0);
    this.pendingFiles.forEach((f, i) => {
      const chip = el('span', 'attach-chip');
      chip.appendChild(icon('attach_file'));
      chip.appendChild(el('span', '', f.name));
      const x = el('button', 'attach-chip-x', '✕') as HTMLButtonElement;
      x.type = 'button';
      x.addEventListener('click', () => { this.pendingFiles.splice(i, 1); this.renderAttachRow(); });
      chip.appendChild(x);
      row.appendChild(chip);
    });
  }

  private async uploadPending(): Promise<AttachmentRef[]> {
    const refs: AttachmentRef[] = [];
    for (const f of this.pendingFiles) {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result));
        r.onerror = () => reject(new Error('read failed'));
        r.readAsDataURL(f);
      });
      const { attachment } = await this.host.api.post<{ attachment: AttachmentRef }>('/api/uploads', {
        name: f.name, contentBase64: dataUrl.split(',')[1] ?? '',
      });
      refs.push(attachment);
    }
    this.pendingFiles = [];
    this.renderAttachRow();
    return refs;
  }

  /* ---------- history rendering ---------- */

  async renderHistory(id: string): Promise<void> {
    const { thread, scroll } = this.els;
    thread.innerHTML = '';
    let history: ChatMsg[] = [];
    try {
      const { session } = await this.host.api.get<{ session: { history: ChatMsg[] } }>(`/api/sessions/${encodeURIComponent(id)}`);
      history = session.history;
    } catch {
      thread.appendChild(el('div', 'empty', 'Could not load that session record.'));
      return;
    }
    this.historyCount = history.length;
    if (!history.length) { this.showEmpty(); return; }
    let prevRole = '';
    let i = 0;
    this.lastAssistantText = '';
    while (i < history.length) {
      const msg = history[i];
      if (msg.role === 'tool') { i++; continue; } // consumed by pairing below
      if (msg.role !== 'user' && msg.role !== 'assistant') { i++; continue; }
      const row = el('div', `message-row ${msg.role}`);
      row.appendChild(avatarAccessory(msg.role, prevRole === msg.role));
      const stack = el('div', 'message-stack');
      if (msg.role === 'user') {
        const bubble = el('div', 'message-bubble');
        bubble.appendChild(document.createTextNode(msg.content));
        stack.appendChild(bubble);
        if (msg.attachments?.length) stack.appendChild(attachmentCards(msg.attachments));
      } else {
        if (msg.reasoning) stack.appendChild(thinkingBlock(msg.reasoning));
        if (msg.content) {
          stack.appendChild(this.host.markdown.render(msg.content));
          this.lastAssistantText = msg.content;
        }
        if (msg.tool_calls?.length) {
          const results = new Map<string, ChatMsg>();
          let j = i + 1;
          while (j < history.length && history[j].role === 'tool') {
            if (history[j].tool_call_id) results.set(history[j].tool_call_id!, history[j]);
            j++;
          }
          const run = el('div', 'tool-run-group');
          const entries: { card: HTMLElement; img: HTMLElement | null }[] = [];
          for (const call of msg.tool_calls) {
            const res = results.get(call.id);
            entries.push({
              card: executionCard(
                call.function.name, call.function.arguments,
                res ? res.content : null,
                res ? 'ok' : 'held', // no result on record: the call never settled
              ),
              // An image the tool showed the model shows the user too
              // (0.85.0) — screenshots and view_image results render
              // in the thread, under their card, never hidden in it.
              img: res?.imageRef ? chatImage(res.imageRef.path) : null,
            });
          }
          if (entries.length >= 2) {
            // Grouped (2026-12-27): a multi-call step folds into one row,
            // collapsed; expanding shows the cards in model order.
            const group = buildToolGroup(false);
            for (const e of entries) {
              addToToolGroup(group, e.card);
              if (e.img) group.querySelector(':scope > .tool-group-body')?.appendChild(e.img);
            }
            run.appendChild(group);
          } else {
            for (const e of entries) {
              run.appendChild(e.card);
              if (e.img) run.appendChild(e.img);
            }
          }
          stack.appendChild(run);
          i = j - 1;
        }
        // Copy belongs to an answer (0.99.2): a tool-only assistant message
        // (thinking + cards, no text) has nothing to copy and the empty
        // actions row just stretched the gap between tool groups.
        if (msg.content) {
          const actions = el('div', 'assistant-message-actions');
          const copy = el('button', 'assistant-message-action') as HTMLButtonElement;
          copy.type = 'button';
          copy.title = 'Copy message';
          copy.appendChild(icon('content_copy'));
          copy.addEventListener('click', () => {
            void navigator.clipboard?.writeText(msg.content).then(() => this.host.toast('Copied', 'success')).catch(() => {});
          });
          actions.appendChild(copy);
          stack.appendChild(actions);
        }
      }
      row.appendChild(stack);
      thread.appendChild(row);
      prevRole = msg.role;
      i++;
    }
    scroll.scrollTop = scroll.scrollHeight;
    void this.renderFooter(history);
  }

  private async refreshSessions(selectId?: string): Promise<void> {
    const select = this.els.select;
    if (!select) return;
    let sessions: string[] = [];
    try { sessions = (await this.host.api.get<{ sessions: string[] }>('/api/sessions')).sessions; } catch { /* leave as-is */ }
    select.innerHTML = '';
    const fresh = document.createElement('option');
    fresh.value = '';
    fresh.textContent = 'New session';
    select.appendChild(fresh);
    for (const id of sessions) {
      const o = document.createElement('option');
      o.value = id;
      o.textContent = id;
      select.appendChild(o);
    }
    select.value = selectId ?? this.currentId ?? '';
  }

  private footerGen = 0;

  private async renderFooter(history?: ChatMsg[]): Promise<void> {
    const footer = this.els.footer;
    if (!footer) return;
    // Serialize by generation: init and renderHistory both call this,
    // and interleaved runs around the provider fetch used to append
    // two footer rows (the parity campaign's double-row nit, 2026-12-17).
    const gen = ++this.footerGen;
    let model = '';
    try { model = (await this.host.api.get<{ model: string }>('/api/admin/provider')).model; } catch { /* footer is furniture */ }
    // 0.93.0: the truthful usage line — model · 42k/512k ctx (8%) · cache
    // 87% · 1.2 s — from the trail's recorded ModelCallFacts. Best-effort:
    // a failed fetch leaves the old chars/4 estimate in place.
    const sid = this.currentId;
    const usage = sid
      ? await this.host.api.get<SessionUsage>(`/api/sessions/${encodeURIComponent(sid)}/usage`).catch(() => null)
      : null;
    if (gen !== this.footerGen) return; // superseded while fetching
    footer.innerHTML = '';
    let tokens = 0;
    if (history) for (const m of history) tokens += Math.ceil((m.content?.length ?? 0) / 4);
    const usageText = usage ? usageLine(usage, model) : '';
    const infoText = usageText || [model, tokens ? `≈${tokens.toLocaleString()} tokens of history` : ''].filter(Boolean).join(' · ');
    const info = el('span', 'agent-footer-info', infoText);
    footer.appendChild(info);
    footer.appendChild(el('span', 'agent-footer-spacer'));
    const mk = (iconName: string, title: string, fn: () => void): HTMLButtonElement => {
      const b = el('button', 'agent-footer-btn') as HTMLButtonElement;
      b.type = 'button';
      b.title = title;
      b.appendChild(icon(iconName));
      b.addEventListener('click', fn);
      return b;
    };
    footer.appendChild(mk('tune', 'Settings', () => this.host.navigate('#/m/_core/settings')));
    footer.appendChild(mk('info', 'About the agent', () => this.host.navigate('#/m/_core/agent-page')));
    footer.appendChild(mk('restart_alt', 'New session', () => {
      if (this.sending) return;
      this.setSession(null);
      if (this.els.select) this.els.select.value = '';
      this.showEmpty();
      void this.renderFooter();
    }));
  }

  /* ---------- the holds bar (v1's consent presentation) ---------- */

  private async showHoldBar(callId: string, tool: string): Promise<void> {
    const bar = this.els.holdbar;
    let hold: Hold | undefined;
    try {
      const { holds } = await this.host.api.get<{ holds: Hold[] }>('/api/holds');
      hold = holds.find((h) => h.callId === callId);
    } catch { /* fall back to the event's own facts */ }
    const args = hold?.args ?? {};
    const target = argSummary(args) || tool;
    const verbs: Record<string, string> = { file_delete: 'Delete', file_write: 'Write', file_read: 'Read', run_code: 'Run', web_read: 'Fetch' };
    const verb = verbs[tool] ?? 'Allow';
    bar.innerHTML = '';
    bar.classList.remove('hidden');
    const text = el('div', 'holdbar-text');
    text.appendChild(document.createTextNode(`${verb} `));
    const strong = el('strong', '', target);
    text.appendChild(strong);
    text.appendChild(document.createTextNode('? Nothing has been changed yet.'));
    const actions = el('div', 'holdbar-actions');
    const cancel = el('button', 'holdbar-btn', 'Cancel') as HTMLButtonElement;
    const confirm = el('button', 'holdbar-btn confirm', verb) as HTMLButtonElement;
    const decide = async (approved: boolean) => {
      cancel.disabled = true; confirm.disabled = true;
      try { await this.host.api.post(`/api/holds/${encodeURIComponent(callId)}/decide`, { approved }); } catch { /* the trail will say */ }
      bar.classList.add('hidden');
    };
    cancel.addEventListener('click', () => void decide(false));
    confirm.addEventListener('click', () => void decide(true));
    actions.append(cancel, confirm);
    bar.append(text, actions);
    this.els.scroll.scrollTop = this.els.scroll.scrollHeight;
  }

  private hideHoldBar(): void {
    this.els.holdbar.classList.add('hidden');
    this.els.holdbar.innerHTML = '';
  }

  /* ---------- sending ---------- */

  async sendFromComposer(): Promise<void> {
    const text = this.els.input.value.trim();
    const files = [...this.pendingFiles];
    if (!text && !files.length) return;
    this.els.input.value = '';
    this.pendingFiles = [];
    this.renderAttachRow();
    await this.send(text || '(see attachments)', files);
  }

  /** Send with explicit text/files — the citizen's compact pill and the
   *  queue ride this too. While a turn runs, sends QUEUE (v1 behavior). */
  async send(text: string, files: File[] = [], command?: string): Promise<void> {
    // Slash commands (0.101.0): a leading '/' is a command, never typed text.
    // Handled here, before the queue, so /stop acts while a turn runs and
    // both mounts (routed composer + citizen pill) behave the same.
    if (!command && !files.length && text.trim().startsWith('/') && await this.handleSlash(text.trim())) return;
    if (this.sending) {
      this.queue.push({ text, files });
      const row = el('div', 'message-row user');
      row.appendChild(avatarAccessory('user', false));
      const stack = el('div', 'message-stack');
      const bubble = el('div', 'message-bubble is-queued');
      bubble.appendChild(document.createTextNode(text));
      stack.appendChild(bubble);
      stack.appendChild(el('div', 'message-queued-state', 'queued'));
      row.appendChild(stack);
      this.els.thread.appendChild(row);
      this.els.scroll.scrollTop = this.els.scroll.scrollHeight;
      return;
    }
    this.sending = true;
    this.setSendState(true);
    this.lastUserText = text;
    const { thread, scroll } = this.els;
    thread.querySelector('.empty')?.remove();

    let attachments: AttachmentRef[] = [];
    if (files.length) {
      this.pendingFiles = files;
      try { attachments = await this.uploadPending(); }
      catch { this.host.toast('Attachment upload failed — sending without it', 'error'); }
    }

    const userRow = el('div', 'message-row user');
    userRow.appendChild(avatarAccessory('user', false));
    const userStack = el('div', 'message-stack');
    const userBubble = el('div', 'message-bubble');
    userBubble.appendChild(document.createTextNode(text));
    userStack.appendChild(userBubble);
    if (attachments.length) userStack.appendChild(attachmentCards(attachments));
    userRow.appendChild(userStack);
    thread.appendChild(userRow);

    // The live area: segments in event order — text runs and execution
    // cards interleave chronologically, the way the turn actually went.
    const live = el('div', 'live-area');
    thread.appendChild(live);
    const progress = el('div', 'turn-progress-row');
    const spin = el('span', 'turn-progress-spin');
    spin.appendChild(icon('progress_activity'));
    const progressLabel = el('span', '', 'Thinking…');
    progress.append(spin, progressLabel);
    live.appendChild(progress);
    // Follow new content only while the reader is pinned to the bottom:
    // scrolling up mid-turn un-pins; coming back to the bottom re-pins
    // (2026-12-27 — the live run used to yank the reader back down).
    let pinned = true;
    const nearBottom = (): boolean => scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 32;
    const follow = (): void => { if (pinned) scroll.scrollTop = scroll.scrollHeight; };
    const onScroll = (): void => { pinned = nearBottom(); };
    scroll.addEventListener('scroll', onScroll, { passive: true });
    scroll.scrollTop = scroll.scrollHeight;

    let textSeg: HTMLElement | null = null;
    let textBuf = '';
    let rafPending = false;
    let thinkingSeg: HTMLElement | null = null;
    let thinkingBuf = '';
    let liveGroup: HTMLElement | null = null;
    let lastLiveCard: HTMLElement | null = null;
    const cardByCall = new Map<string, HTMLElement>();
    let turnSessionId: string | null = this.currentId;
    let errorShown = '';

    const flush = () => {
      rafPending = false;
      if (textSeg) {
        // Live markdown (0.93.0): the preview renders like the settled view
        // does; plain text stays the fallback if the render throws.
        try { textSeg.replaceChildren(this.host.markdown.render(textBuf || ' ')); }
        catch { textSeg.textContent = textBuf; }
      }
      follow();
    };
    const openTextSeg = (): HTMLElement => {
      if (!textSeg) {
        const row = el('div', 'message-row assistant');
        row.appendChild(avatarAccessory('assistant', false));
        const stack = el('div', 'message-stack');
        textSeg = el('div', 'live-text message-markdown');
        stack.appendChild(textSeg);
        row.appendChild(stack);
        live.appendChild(row);
      }
      return textSeg;
    };

    this.abortCtl = new AbortController();
    let sseBuffer = '';
    try {
      let spaceId: string | null = null;
      try { spaceId = localStorage.getItem('ca2-space'); } catch { /* private mode */ }
      let benchId: string | null = null;
      try { benchId = localStorage.getItem('ca2-bench'); } catch { /* private mode */ }
      const payload: Record<string, unknown> = { message: text };
      if (command) payload.command = command; // slash commands (0.101.0): /nudge rides a turn
      if (this.currentId) payload.sessionId = this.currentId;
      if (spaceId) payload.spaceId = spaceId;
      if (benchId) payload.benchId = benchId;
      if (attachments.length) payload.attachments = attachments;
      await this.host.api.stream('/api/chat', payload, (chunk) => {
        sseBuffer += chunk;
        sseBuffer = parseSse(sseBuffer, (evt) => {
          if (evt.type === 'turn-start' && typeof evt.sessionId === 'string') {
            turnSessionId = evt.sessionId;
            this.setSession(turnSessionId);
          } else if (evt.type === 'assistant-delta' && typeof evt.text === 'string') {
            progress.remove();
            // A text run after a card run ends the live group (2026-12-27).
            liveGroup = null;
            lastLiveCard = null;
            openTextSeg();
            textBuf += evt.text;
            if (!rafPending) { rafPending = true; requestAnimationFrame(flush); }
          } else if (evt.type === 'assistant-reasoning-delta' && typeof evt.text === 'string') {
            // Reasoning capture (0.94.0): thinking streams into a collapsed
            // block above the answer; the answer row arrives after it.
            if (!thinkingSeg) {
              // A fresh reasoning segment opens a new model step (0.99.3):
              // clear the live group boundary so this step's tool cards do
              // not fold into the previous step's group at the top of the
              // thread (which piled every card above every Thinking block).
              liveGroup = null;
              lastLiveCard = null;
              thinkingSeg = thinkingBlock('');
              live.appendChild(thinkingSeg);
            }
            thinkingBuf += evt.text;
            const body = thinkingSeg.querySelector('.thinking-text');
            if (body) body.textContent = thinkingBuf;
            follow(); // pinned-gated: reasoning no longer yanks the reader down
          } else if (evt.type === 'dispatch-start') {
            textSeg = null; textBuf = '';
            thinkingSeg = null; thinkingBuf = '';
            const card = executionCard(evt.tool ?? 'tool', typeof evt.args === 'string' ? evt.args : '', null, 'running', typeof evt.argsSummary === 'string' ? evt.argsSummary : undefined);
            if (evt.callId) cardByCall.set(evt.callId, card);
            if (liveGroup) {
              addToToolGroup(liveGroup, card);
            } else if (lastLiveCard && lastLiveCard.parentElement === live) {
              // Second consecutive call: fold the pair into one group.
              const g = buildToolGroup(true);
              live.insertBefore(g, lastLiveCard);
              addToToolGroup(g, lastLiveCard);
              addToToolGroup(g, card);
              liveGroup = g;
              lastLiveCard = null;
            } else {
              live.appendChild(card);
              lastLiveCard = card;
            }
            progressLabel.textContent = `Running ${evt.tool ?? 'tool'}…`;
            if (!progress.parentElement) live.appendChild(progress);
            follow();
          } else if (evt.type === 'dispatch') {
            const card = evt.callId ? cardByCall.get(evt.callId) : undefined;
            if (card) {
              setCardStatus(card, evt.status === 'ok' ? 'ok' : 'error', typeof evt.durationMs === 'number' ? evt.durationMs : undefined);
              setCardOutput(card, evt.output, evt.status ?? 'ok');
            }
            progressLabel.textContent = 'Thinking…';
          } else if (evt.type === 'hold') {
            const card = evt.callId ? cardByCall.get(evt.callId) : undefined;
            if (card) setCardStatus(card, 'held');
            void this.showHoldBar(evt.callId ?? '', evt.tool ?? 'tool');
          } else if (evt.type === 'hold-released') {
            this.hideHoldBar();
            const card = evt.callId ? cardByCall.get(evt.callId) : undefined;
            if (card && !evt.approved) setCardStatus(card, 'error');
          } else if (evt.type === 'turn-end') {
            if (typeof evt.error === 'string' && evt.error) errorShown = evt.error;
            else if (evt.outcome && evt.outcome !== 'answered') errorShown = `the turn ended: ${evt.outcome}`;
          } else if (evt.type === 'turn-error') {
            errorShown = evt.error ?? 'the turn failed';
          }
        });
      }, this.abortCtl.signal);
    } catch (err) {
      // 0.100.1: a real stream error keeps a turn error the stream already
      // delivered (the catch used to overwrite it with the generic line)
      // and names the underlying cause so the banner is diagnosable.
      if ((err as Error).name !== 'AbortError' && !errorShown) {
        const detail = err instanceof Error && err.message ? ` (${err.message.slice(0, 160)})` : '';
        errorShown = `The stream broke${detail} — check the trail for the record.`;
      }
    }
    this.abortCtl = null;
    // A reader who scrolled away mid-turn keeps their place across the
    // settle re-render.
    const readerAway = pinned ? null : scroll.scrollTop;
    scroll.removeEventListener('scroll', onScroll);
    progress.remove();

    this.sending = false;
    this.setSendState(false);
    if (turnSessionId) {
      this.setSession(turnSessionId);
      await this.renderHistory(turnSessionId);
      if (readerAway !== null) scroll.scrollTop = readerAway;
      await this.refreshSessions(turnSessionId);
    } else {
      live.remove();
      userRow.remove();
    }
    if (errorShown) {
      const box = el('div', 'error-box');
      box.appendChild(document.createTextNode(`⚠ ${errorShown}`));
      if (this.lastUserText) {
        const retry = el('button', 'error-retry', 'Retry') as HTMLButtonElement;
        retry.type = 'button';
        retry.disabled = this.sending;
        retry.title = 'Send the last message again';
        retry.addEventListener('click', () => {
          if (this.sending || !this.lastUserText) return;
          box.remove();
          void this.send(this.lastUserText);
        });
        box.appendChild(retry);
      }
      thread.appendChild(box);
    }
    // Pin-gated: a reader who scrolled away is not yanked back at settle.
    follow();
    this.onSettled?.();
    const next = this.queue.shift();
    if (next) await this.send(next.text, next.files);
  }

  private setSendState(sending: boolean): void {
    const btn = this.els.sendBtn;
    btn.classList.toggle('is-stop', sending);
    btn.innerHTML = '';
    btn.appendChild(icon(sending ? 'stop' : 'send'));
    btn.title = sending ? 'Stop' : 'Send';
    this.els.thread.querySelectorAll('.error-retry').forEach((b) => { (b as HTMLButtonElement).disabled = sending; });
  }

  dispose(): void {
    this.abortCtl?.abort();
  }
}

/* ============================ the citizen ============================ */

interface Presence {
  v?: number;
  x: number | null; y: number | null;
  dock: 'left' | 'right';
  mode: 'compact' | 'full';
  hiddenEdge: 'left' | 'right' | 'top' | 'bottom' | null;
  height: number;
  hintSeen: boolean;
}

function loadPresence(): Presence {
  // v2 (visual-parity pass): the rest state is v1's — docked bottom-left
  // in compact mode. A pre-v2 record resets once to those defaults.
  const d: Presence = { v: 2, x: null, y: null, dock: 'left', mode: 'compact', hiddenEdge: null, height: 590, hintSeen: false };
  try {
    const raw = localStorage.getItem(PRESENCE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Presence>;
      if (parsed.v === 2) return { ...d, ...parsed };
    }
  } catch { /* fresh state */ }
  return d;
}

function savePresence(p: Presence): void {
  try { localStorage.setItem(PRESENCE_KEY, JSON.stringify(p)); } catch { /* private mode */ }
}

function surfaceEls(root: HTMLElement): SurfaceEls | null {
  const thread = root.querySelector('#agent-thread');
  const scroll = root.querySelector('#agent-scroll');
  const input = root.querySelector('#agent-input');
  const sendBtn = root.querySelector('#agent-send');
  const holdbar = root.querySelector('#agent-holdbar');
  const attachrow = root.querySelector('#agent-attachrow');
  const fileInput = root.querySelector('#agent-file');
  if (!thread || !scroll || !input || !sendBtn || !holdbar || !attachrow || !fileInput) return null;
  return {
    root, thread: thread as HTMLElement, scroll: scroll as HTMLElement,
    input: input as HTMLTextAreaElement, sendBtn: sendBtn as HTMLButtonElement,
    select: root.querySelector('#agent-session-select') as HTMLSelectElement | null,
    holdbar: holdbar as HTMLElement, attachrow: attachrow as HTMLElement,
    fileInput: fileInput as HTMLInputElement,
    footer: root.querySelector('#agent-footer') as HTMLElement | null,
  };
}

export function createStore(host: ModuleHostApi): ModuleStore {
  let surface: ChatSurface | null = null;
  return {
    async mount(stageEl) {
      const els = surfaceEls(stageEl);
      if (!els) return;
      surface = new ChatSurface(host, els);
      const cluster = stageEl.querySelector('#citizen-cluster');
      if (cluster) setupCitizen(host, surface, stageEl, cluster as HTMLElement);
      await surface.init();
      surface.onSettled?.(); // let the citizen bubble reflect the loaded history
    },
    unmount() {
      surface?.dispose();
      surface = null;
    },
  };
}

/** Slash command palette (0.101.0): a floating list above the composer,
 *  open while the input is a leading '/' with no whitespace. Arrow keys
 *  move, Tab completes the name, Enter on an exact name runs it (Enter on
 *  a partial completes it), Escape or a click elsewhere closes, a click on
 *  a row runs it. The selected row's summary shows as the preview line.
 *  Attached to BOTH composer inputs (routed textarea + citizen pill). One
 *  palette open at a time (module-level closer — the two inputs never
 *  show two lists), and the list clamps to the viewport when the composer
 *  sits low on a short viewport. */
let paletteCloser: (() => void) | null = null;
function attachCommandPalette(surface: ChatSurface, input: HTMLInputElement | HTMLTextAreaElement): void {
  let pal: HTMLElement | null = null;
  let matches: CommandSpec[] = [];
  let index = 0;
  let query = '';

  const close = (): void => { if (pal) { pal.remove(); pal = null; } matches = []; index = 0; query = ''; if (paletteCloser === close) paletteCloser = null; };
  const place = (): void => {
    if (!pal) return;
    const r = input.getBoundingClientRect();
    const vh = window.innerHeight;
    const h = pal.offsetHeight;
    let bottom = vh - r.top + 6;
    if (vh - bottom - h < 8) bottom = Math.max(8, vh - h - 8); // clamp: never clip the top rows
    pal.style.left = `${Math.max(8, r.left)}px`;
    pal.style.width = `${Math.max(300, r.width)}px`;
    pal.style.bottom = `${bottom}px`;
  };
  const draw = (): void => {
    if (!pal) return;
    const sel = matches[index];
    pal.innerHTML = '';
    for (let i = 0; i < matches.length; i++) {
      const c = matches[i];
      const row = document.createElement('button');
      row.type = 'button';
      row.className = `command-row${i === index ? ' is-selected' : ''}`;
      row.dataset.name = c.name;
      const name = document.createElement('span');
      name.className = 'command-name';
      name.textContent = `/${c.name}${c.args ? ` ${c.args}` : ''}`;
      row.appendChild(name);
      row.addEventListener('mousedown', (ev) => { ev.preventDefault(); pick(c); });
      row.addEventListener('mouseenter', () => { if (index !== i) { index = i; draw(); } });
      pal.appendChild(row);
    }
    const prev = document.createElement('div');
    prev.className = 'command-preview';
    prev.textContent = sel ? `${sel.summary} · ${COMMAND_KIND_LABEL[sel.kind]}` : '';
    pal.appendChild(prev);
    place();
  };
  const complete = (c: CommandSpec): void => {
    input.value = `/${c.name}${c.args ? ' ' : ''}`;
    close();
  };
  const run = (c: CommandSpec): void => {
    close();
    input.value = '';
    void surface.handleSlash(`/${c.name}`);
  };
  const pick = (c: CommandSpec): void => {
    // Click = run the command (no core command takes arguments in 0.101.0).
    if (c.args) complete(c); else run(c);
  };
  const open = (): void => {
    const raw = input.value;
    if (!raw.startsWith('/') || /\s/.test(raw)) { close(); return; }
    const q = raw.slice(1).toLowerCase();
    const next = surface.catalog.filter((c) => c.name.startsWith(q));
    if (!next.length) { close(); return; }
    if (q !== query) { query = q; index = 0; }
    matches = next;
    if (index >= matches.length) index = 0;
    if (!pal) { paletteCloser?.(); pal = document.createElement('div'); pal.className = 'command-palette'; document.body.appendChild(pal); paletteCloser = close; }
    draw();
  };
  input.addEventListener('input', open);
  // Runs BEFORE the composer's Enter-to-send handler (attached first, and an
  // exact-name Enter stops propagation).
  input.addEventListener('keydown', (ev: KeyboardEvent) => {
    if (!pal) return;
    if (ev.key === 'ArrowDown') { ev.preventDefault(); index = (index + 1) % matches.length; draw(); }
    else if (ev.key === 'ArrowUp') { ev.preventDefault(); index = (index - 1 + matches.length) % matches.length; draw(); }
    else if (ev.key === 'Tab') { ev.preventDefault(); complete(matches[index]); }
    else if (ev.key === 'Enter' && !ev.shiftKey) {
      const sel = matches[index];
      const typed = input.value.slice(1).toLowerCase();
      if (sel && sel.name === typed && !sel.args) { ev.preventDefault(); ev.stopImmediatePropagation(); run(sel); }
      else if (sel) { ev.preventDefault(); ev.stopImmediatePropagation(); complete(sel); }
    } else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopImmediatePropagation(); close(); }
  });
  document.addEventListener('pointerdown', (ev) => {
    if (!pal) return;
    const t = ev.target as Node | null;
    if (t && (t === input || pal.contains(t))) return;
    close();
  });
  window.addEventListener('resize', close);
}

/* The floating presence: avatar, compact mode, edge-hide, free placement.
   v1's onscreen_agent behavior, in the citizen root the host provides. */
function setupCitizen(host: ModuleHostApi, surface: ChatSurface, root: HTMLElement, cluster: HTMLElement): void {
  const p = loadPresence();
  const avatar = root.querySelector('#citizen-avatar') as HTMLButtonElement;
  const panel = root.querySelector('#citizen-panel') as HTMLElement;
  const compact = root.querySelector('#citizen-compact') as HTMLElement;
  const bubble = root.querySelector('#citizen-bubble') as HTMLElement;
  const hint = root.querySelector('#citizen-hint') as HTMLElement;
  const pillInput = root.querySelector('#citizen-input') as HTMLInputElement;
  const pillSend = root.querySelector('#citizen-send') as HTMLButtonElement;
  const resize = root.querySelector('#citizen-resize') as HTMLElement;

  // Positioning is AVATAR-anchored (checkpoint fix, 2026-12-17): the cluster
  // box changes width whenever the dock flips or the panel opens, so placing
  // the box by its own corner teleports the avatar by the sibling column's
  // width. Every placement therefore goes through the avatar's rect, and a
  // keep-on-screen pass guarantees the whole cluster — panel included —
  // stays inside the viewport from any drop point.
  const placeCluster = (left: number, top: number): void => {
    p.x = Math.round(left); p.y = Math.round(top);
    cluster.style.left = `${p.x}px`;
    cluster.style.top = `${p.y}px`;
    cluster.style.right = 'auto';
    cluster.style.bottom = 'auto';
  };
  const moveAvatarTo = (left: number, top: number): void => {
    const cr = cluster.getBoundingClientRect();
    const ar = avatar.getBoundingClientRect();
    placeCluster(cr.left + (left - ar.left), cr.top + (top - ar.top));
  };
  const keepOnScreen = (): void => {
    if (p.x === null || p.y === null || p.hiddenEdge) return;
    const cr = cluster.getBoundingClientRect();
    let dx = 0; let dy = 0;
    if (cr.bottom > window.innerHeight - 8) dy = (window.innerHeight - 8) - cr.bottom;
    if (cr.top + dy < 8) dy = 8 - cr.top;
    if (cr.right > window.innerWidth - 8) dx = (window.innerWidth - 8) - cr.right;
    if (cr.left + dx < 8) dx = 8 - cr.left;
    if (dx !== 0 || dy !== 0) placeCluster(cr.left + dx, cr.top + dy);
  };

  const apply = (): void => {
    if (p.x !== null && p.y !== null) {
      cluster.style.left = `${p.x}px`;
      cluster.style.top = `${p.y}px`;
      cluster.style.right = 'auto';
      cluster.style.bottom = 'auto';
    }
    cluster.classList.toggle('dock-left', p.dock === 'left');
    cluster.classList.toggle('dock-right', p.dock === 'right');
    panel.classList.toggle('hidden', p.mode !== 'full' || !!p.hiddenEdge);
    compact.classList.toggle('hidden', p.mode !== 'compact' || !!p.hiddenEdge);
    panel.style.height = `${Math.min(p.height, Math.max(240, window.innerHeight - 140))}px`;
    cluster.classList.remove('edge-left', 'edge-right', 'edge-top', 'edge-bottom');
    if (p.hiddenEdge) cluster.classList.add(`edge-${p.hiddenEdge}`);
    avatar.classList.toggle('is-hidden-edge', !!p.hiddenEdge);
    keepOnScreen();
    savePresence(p);
  };

  const updateBubble = (): void => {
    const text = surface.latestReply.trim();
    bubble.classList.toggle('hidden', p.mode !== 'compact' || !!p.hiddenEdge || !text);
    if (text) bubble.textContent = text.length > 260 ? `${text.slice(0, 260)}…` : text;
  };
  surface.onSettled = updateBubble;

  const setMode = (mode: 'compact' | 'full'): void => {
    // Opening/closing the panel changes the cluster's width; re-anchor the
    // avatar to the exact spot it occupied so the toggle never moves it.
    const before = avatar.getBoundingClientRect();
    p.mode = mode;
    apply();
    updateBubble();
    if (p.x !== null && !p.hiddenEdge) {
      moveAvatarTo(before.left, before.top);
      keepOnScreen();
      savePresence(p);
    }
  };

  avatar.addEventListener('click', () => {
    if (suppressClick) return;
    p.hintSeen = true;
    hint.classList.add('hidden');
    if (p.hiddenEdge) { p.hiddenEdge = null; apply(); return; }
    setMode(p.mode === 'compact' ? 'full' : 'compact');
  });
  bubble.addEventListener('click', () => setMode('full'));
  root.querySelector('#citizen-compact-btn')?.addEventListener('click', () => setMode('compact'));

  const statusEls = [root.querySelector('#citizen-status'), root.querySelector('#citizen-head-status')]
    .filter((n): n is HTMLElement => !!n);
  const setStatus = (working: boolean): void => {
    for (const s of statusEls) s.textContent = s.id === 'citizen-status' ? (working ? 'Working…' : 'Ready.') : (working ? 'Working…' : 'Ready');
  };
  const settledBefore = surface.onSettled;
  surface.onSettled = (): void => { setStatus(false); settledBefore?.(); };

  // Slash commands (0.101.0): the citizen pill gets the same palette as
  // the routed composer; its key listener attaches before the Enter
  // listener below so Enter accepts a palette row.
  attachCommandPalette(surface, pillInput);
  const pillGo = (): void => {
    const text = pillInput.value.trim();
    if (!text) return;
    pillInput.value = '';
    setStatus(true);
    void surface.send(text);
  };
  pillSend.addEventListener('click', pillGo);
  pillInput.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') pillGo(); });
  root.querySelector('#agent-send')?.addEventListener('click', () => setStatus(true));
  root.querySelector('#citizen-more')?.addEventListener('click', () => setMode('full'));
  root.querySelector('#citizen-expand')?.addEventListener('click', () => host.navigate('#/m/_core/agent'));

  // Wheel over the avatar scrolls the thread (v1's forwarding).
  avatar.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    const scroller = root.querySelector('#agent-scroll');
    if (scroller) scroller.scrollTop += ev.deltaY;
  }, { passive: false });

  // Drag by the avatar: the grab point stays under the pointer (avatar-
  // anchored, see above), dock follows the avatar's side, and edge-hide
  // engages only from COMPACT mode with the avatar itself at the edge —
  // an open panel is never swallowed by a drag (checkpoint fix, 2026-12-17).
  let suppressClick = false;
  const onDragStart = (ev: PointerEvent): void => {
    const handle = ev.currentTarget as HTMLElement;
    // Pressing a hidden edge's sliver restores it immediately — the
    // restore never waits on a clean click landing (0.44.2).
    if (p.hiddenEdge) { p.hiddenEdge = null; apply(); updateBubble(); }
    const ar = avatar.getBoundingClientRect();
    const grabDX = ev.clientX - ar.left; const grabDY = ev.clientY - ar.top;
    let moved = false;
    handle.setPointerCapture(ev.pointerId);
    const onMove = (mv: PointerEvent): void => {
      if (!moved && Math.hypot(mv.clientX - ev.clientX, mv.clientY - ev.clientY) < 5) return;
      moved = true;
      suppressClick = true;
      p.hiddenEdge = null;
      moveAvatarTo(mv.clientX - grabDX, mv.clientY - grabDY);
      keepOnScreen();
      savePresence(p);
    };
    const onUp = (up: PointerEvent): void => {
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
      if (!moved) return;
      window.setTimeout(() => { suppressClick = false; }, 50);
      const r = avatar.getBoundingClientRect();
      p.dock = r.left + r.width / 2 < window.innerWidth / 2 ? 'left' : 'right';
      p.hiddenEdge = null;
      if (p.mode === 'compact') {
        // Edge intent is read from the POINTER, not the avatar's rect:
        // the on-screen clamp holds the cluster inside the viewport
        // during the drag, so the avatar itself may never reach the
        // edge (its sibling column leads on the dock side) — the
        // pointer is what the user actually put at the edge (0.44.3).
        if (up.clientX <= 10) p.hiddenEdge = 'left';
        else if (up.clientX >= window.innerWidth - 10) p.hiddenEdge = 'right';
        else if (up.clientY <= 10) p.hiddenEdge = 'top';
      }
      apply();
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
  };
  avatar.addEventListener('pointerdown', onDragStart);
  (root.querySelector('#citizen-grip') as HTMLElement | null)?.addEventListener('pointerdown', onDragStart);

  // Peek: approaching a hidden edge's sliver offers the agent back.
  cluster.addEventListener('pointerenter', () => cluster.classList.add('is-peeking'));
  cluster.addEventListener('pointerleave', () => cluster.classList.remove('is-peeking'));

  // The resize grip: the panel's height is the user's (persisted).
  resize.addEventListener('pointerdown', (ev) => {
    const startY = ev.clientY; const startH = p.height;
    resize.setPointerCapture(ev.pointerId);
    const onMove = (mv: PointerEvent): void => {
      p.height = Math.min(Math.max(startH + (mv.clientY - startY), 240), Math.round(window.innerHeight * 0.85));
      panel.style.height = `${p.height}px`;
    };
    const onUp = (): void => {
      resize.removeEventListener('pointermove', onMove);
      resize.removeEventListener('pointerup', onUp);
      savePresence(p);
    };
    resize.addEventListener('pointermove', onMove);
    resize.addEventListener('pointerup', onUp);
  });

  apply();
  updateBubble();
  if (!p.hintSeen) {
    hint.classList.remove('hidden');
    window.setTimeout(() => hint.classList.add('hidden'), 6000);
  }
}

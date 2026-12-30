import type { ModuleHostApi, ModuleStore } from 'ca:host';
import { buildContextInfo, buildContextDisplay, type PromptSnapshot, type TrailRecordLite, type ChatMsgLite } from './context.js';
import { attachCommandPalette, setupCitizen } from './citizen.js';

// The agent module's store — the chat surface AND the floating citizen
// (Fidelity Pass Step 3, restoring v1's onscreen_agent). One store, two
// mounts: the routed view (the full chat page) and the citizen mount (the
// avatar + compact/full floating presence, in citizen.html). The
// discipline is unchanged since Phase 2B: the stream is a preview; the
// session record is the truth; settled state wins. Tool events read the
// backend's TYPED fields (tool / status / approved) — never the old
// name/ok/decision names.
//
// L1 fork (2026-12-19, from ca2-habitat 0.81.0): the citizen improvements —
// panel-head drag, Escape closes full, composer focus on open, busy status
// driven by the real send state, throttled markdown in the live preview,
// follow-only-when-pinned scrolling, cross-mount session/settle sync via
// host.events, width resize on the panel's outer edge, and the height grip
// moved to the panel's TOP edge (drag up to grow; bottom stays anchored).
// L1 fork (2026-12-20): the context window display — a summary chip in the
// footer (percentage + mini bar) that opens the detailed card (stacked bar,
// per-category token estimates, Latest run In/Out/Cached) — see context.ts.
// Also in this fork: deep-link params on the agent route — ?s=<sessionId>
// adopts that session, ?ctx=open starts the context card open.
// L1 fork (2026-12-27): the open panel's top collision edge is the top
// bar (topLimit), and dragging the avatar dynamically fits the panel —
// height between the top bar and the cluster's bottom edge, width to the
// viewport edge on the far side of the dock. Placement/fit math reads the
// avatar's LAYOUT box (avatarBox), not its animated bounding rect. In the
// upper half the panel flips vertically (flip-y, v1's invert): it hangs
// DOWN from the avatar's top edge — composer top, thread below, head
// bottom, height grip on the bottom. The panel is ABSOLUTELY positioned
// inside the cluster (the cluster box is just the avatar) and its box is
// recomputed directly from the avatar position every frame (computeGeom /
// layoutPanel): orientation and dock BLEND across a band around the
// midlines, so dragging slides smoothly and every intermediate box stays
// inside the viewport by construction. At drop the box settles to the
// nearest orientation with a short CSS transition.
// L1 fork (2026-12-27b): the compact reply preview redesigned — the white
// textContent bubble is now a dark glass card: name header + dismiss, the
// reply rendered through host.markdown.render (the one markdown path),
// clamped with a soft fade when there is more, and an "Open chat" footer.
// It hides while a turn is running, re-clamps the cluster when it appears,
// and hides the hint. A dismissed preview can be brought back with the
// #citizen-preview bubble button in the compact pill (shown while a reply
// exists and the card is hidden), so dismiss is never a dead end.
// L1 fork (2026-12-29d): the floating citizen's behavior (presence,
// command palette attach, setupCitizen and the edge-hide mechanism) now
// lives in citizen.ts; this file keeps the chat surface. Edge-hide gained
// flush-to-edge slivers, live drag intent, flick/four-edge arming, safe
// sliver restore, keyboard peek and resize/fit sync.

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

/** Session usage (0.93.0), from /api/sessions/:id/usage — the real
 *  configured context window and the last call's facts. The context card
 *  renders them (2026-12-27: the footer keeps only the model name). */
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
 *  catalog is the source of truth; this list keeps the palette alive. */
const FALLBACK_COMMANDS: CommandSpec[] = [
  { name: 'nudge', summary: 'Continue from where the model left off — no new message.', kind: 'turn' },
  { name: 'retry', summary: 'Send your last message again.', kind: 'client' },
  { name: 'stop', summary: 'Stop the turn that is running.', kind: 'client' },
  { name: 'new', summary: 'Start a new session.', kind: 'client' },
  { name: 'compact', summary: "Compact this session's history now.", kind: 'server' },
  { name: 'usage', summary: 'Context, cache and last call for this session.', kind: 'client' },
  { name: 'help', summary: 'List the available commands.', kind: 'client' },
];

/** Leading-slash parse (mirror of the backend's parseSlash). */
function parseCommandText(text: string): { name: string; rest: string } | null {
  const m = /^\/([A-Za-z][A-Za-z0-9_-]*)(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!m) return null;
  return { name: m[1].toLowerCase(), rest: (m[2] ?? '').trim() };
}

/** One usage line for /usage (this fork has no footer usageLine — the
 *  context card owns those numbers). Same facts: model · ctx · cache · s. */
function usageSummary(u: SessionUsage): string {
  const parts: string[] = [];
  if (u.model) parts.push(u.model);
  const c = u.lastCall ?? null;
  const prompt = typeof c?.promptTokens === 'number' ? c.promptTokens : null;
  const win = typeof u.contextWindow === 'number' ? u.contextWindow : 0;
  const fmt = (n: number): string => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
  if (prompt !== null && win > 0) parts.push(`${fmt(prompt)}/${fmt(win)} ctx (${Math.round((prompt / win) * 100)}%)`);
  if (prompt !== null && prompt > 0 && typeof c?.cachedTokens === 'number') parts.push(`cache ${Math.round((c.cachedTokens / prompt) * 100)}%`);
  if (c && (typeof c.ttftMs === 'number' || typeof c.generationMs === 'number')) parts.push(`${(((c.ttftMs ?? 0) + (c.generationMs ?? 0)) / 1000).toFixed(1)} s`);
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
  img.alt = 'Attached image';
  img.loading = 'lazy';
  img.title = 'Open full size (Enter or Space)';
  img.setAttribute('role', 'button');
  img.tabIndex = 0;
  img.setAttribute('aria-label', 'Open attached image in a new tab');
  img.addEventListener('click', () => window.open(src, '_blank'));
  img.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
    e.preventDefault();
    window.open(src, '_blank');
  });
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
  agentContext: HTMLElement | null;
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
  private lastHistory: ChatMsg[] = [];
  private contextOpen = false;
  private contextCleanup: (() => void) | null = null;
  private contextsCleanup: (() => void) | null = null;
  private onRegistryChange = (): void => { void this.renderContexts(); };
  onSettled: (() => void) | null = null;
  onBusy: ((busy: boolean) => void) | null = null;
  onChange: (() => void) | null = null;
  instanceId = '';

  constructor(private host: ModuleHostApi, private els: SurfaceEls) {
    try { this.currentId = localStorage.getItem(SESSION_KEY); } catch { /* private mode */ }
  }

  get sessionId(): string | null { return this.currentId; }
  get busy(): boolean { return this.sending; }
  get latestReply(): string { return this.lastAssistantText; }
  get catalog(): CommandSpec[] { return this.commands; }

  private emit(name: string, detail: Record<string, unknown>): void {
    try { this.host.events.emit(name, { ...detail, source: this.instanceId }); } catch { /* signals are best-effort */ }
  }

  private setSession(id: string | null): void {
    const prev = this.currentId;
    this.currentId = id;
    try {
      if (id) localStorage.setItem(SESSION_KEY, id);
      else localStorage.removeItem(SESSION_KEY);
    } catch { /* private mode */ }
    if (prev !== id) this.emit('_core.agent.session', { sessionId: id });
    this.onChange?.();
  }

  /** Take another mount's session choice without re-emitting it. */
  adoptSession(id: string | null): void {
    if (this.currentId === id) return;
    this.currentId = id;
    try {
      if (id) localStorage.setItem(SESSION_KEY, id);
      else localStorage.removeItem(SESSION_KEY);
    } catch { /* private mode */ }
    if (this.els.select) this.els.select.value = id ?? '';
    this.onChange?.();
  }

  /** Start a fresh conversation from the new-session button or shell command. */
  startNewSession(): void {
    if (this.sending) return;
    this.setSession(null);
    if (this.els.select) this.els.select.value = '';
    this.showEmpty();
    void this.renderFooter();
    this.els.input.focus();
  }

  /** Re-render from the record without changing state (cross-mount sync). */
  async resync(): Promise<void> {
    if (this.currentId) await this.renderHistory(this.currentId);
    else this.showEmpty();
    await this.refreshSessions(this.currentId ?? undefined);
    // Let the citizen bubble follow the re-render (0.99.4) — a switch to an
    // empty session clears it instead of showing the old reply.
    this.onSettled?.();
    this.onChange?.();
  }

  /** Context-provider contract (OS Item 5): concise summaries published by
   *  other apps through host.shell, shown with explicit provenance and only
   *  their permitted actions. Providers that are unavailable or unpublished
   *  vanish — no neighbor DOM or private state is ever read. */
  async renderContexts(): Promise<void> {
    const box = this.els.agentContext;
    if (!box) return;
    let contexts: Awaited<ReturnType<ModuleHostApi['shell']['listContexts']>> = [];
    try { contexts = await this.host.shell.listContexts(); } catch { contexts = []; }
    box.innerHTML = '';
    if (!contexts.length) { box.classList.add('hidden'); return; }
    box.classList.remove('hidden');
    for (const ctx of contexts) {
      const card = el('div', 'agent-context-card');
      card.dataset.contextId = ctx.id;
      card.dataset.contextOwner = ctx.ownerId;
      card.dataset.contextProvider = ctx.contextId;
      const head = el('div', 'agent-context-head');
      head.appendChild(el('span', 'agent-context-title', ctx.title));
      head.appendChild(el('span', 'agent-context-provenance', `Provided by ${ctx.provenance.ownerTitle} (${ctx.provenance.ownerId})`));
      card.appendChild(head);
      card.appendChild(el('div', 'agent-context-summary', ctx.summary));
      if (ctx.actions.length) {
        const row = el('div', 'agent-context-actions');
        for (const action of ctx.actions) {
          const b = el('button', 'agent-context-action', action.title) as HTMLButtonElement;
          b.type = 'button';
          b.dataset.command = action.id;
          b.addEventListener('click', () => { void this.host.shell.runCommand(action.id); });
          row.appendChild(b);
        }
        card.appendChild(row);
      }
      box.appendChild(card);
    }
  }

  async init(): Promise<void> {
    const { input, sendBtn, select, fileInput } = this.els;
    // Slash commands (0.101.0): catalog + composer palette. The palette's
    // key listener attaches BEFORE the Enter-to-send listener below so
    // Enter accepts a palette row instead of sending a half-typed command.
    void this.loadCommands();
    this.contextsCleanup = this.host.shell.onContexts(() => { void this.renderContexts(); });
    window.addEventListener('ca:shell-registry-changed', this.onRegistryChange);
    void this.renderContexts();
    attachCommandPalette(this, input);
    sendBtn.addEventListener('click', () => {
      if (this.sending) { this.abortCtl?.abort(); return; }
      void this.sendFromComposer();
    });
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); void this.sendFromComposer(); }
    });
    this.els.root.querySelector('#agent-new')?.addEventListener('click', () => {
      this.startNewSession();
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
    // Deep-link params (2026-12-20): ?s=<sessionId> adopts that session,
    // ?ctx=open starts the context card open — pure convenience over the
    // same state the picker and the chip produce.
    try {
      const m = /\?(.*)$/.exec(location.hash);
      const q = new URLSearchParams(m?.[1] ?? '');
      const want = q.get('s');
      if (want) this.adoptSession(want);
      if (q.get('ctx') === 'open') this.contextOpen = true;
    } catch { /* no params */ }
    await this.refreshSessions();
    if (this.currentId) await this.renderHistory(this.currentId);
    else { this.showEmpty(); await this.renderFooter(); }
    this.onChange?.();
  }

  private showEmpty(): void {
    this.els.thread.innerHTML = '';
    this.els.thread.appendChild(el('div', 'empty', 'Send a message to start the onscreen agent thread.'));
    this.lastHistory = [];
    // A new/empty session has no reply (0.99.4): the compact bubble read
    // this leftover text and showed the previous session's answer.
    this.lastAssistantText = '';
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
      this.addCommandNote(usageSummary(usage) || 'no calls recorded for this session yet');
      return true;
    }
    if (spec.name === 'compact') {
      if (this.sending) { this.addCommandNote('a turn is running — /stop it first, then /compact'); return true; }
      if (!this.currentId) { this.addCommandNote('no session yet — nothing to compact'); return true; }
      const sid = this.currentId;
      try {
        const r = await this.host.api.post<{ ok: boolean; changed: boolean; note?: string; error?: string }>(`/api/sessions/${encodeURIComponent(sid)}/compact`, {});
        this.addCommandNote(r.ok ? (r.note ?? 'compacted') : `compact failed: ${r.error ?? 'unknown error'}`);
      } catch (err) {
        this.addCommandNote(`compact failed: ${err instanceof Error ? err.message : 'request failed'}`);
      }
      return true;
    }
    if (spec.kind === 'turn') {
      if (this.sending) { this.addCommandNote('a turn is already running — /stop it first or wait'); return true; }
      if (spec.name === 'nudge' && (!this.currentId || this.lastHistory.length === 0)) {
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
    if (!history.length) { this.showEmpty(); return; }
    this.lastHistory = history;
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
        // Copy belongs to an answer (0.99.2): a tool-only assistant
        // message (thinking + cards, no text) has nothing to copy and the
        // empty actions row just stretched the gap between tool groups.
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
    // The history is the surface's last loaded one when the caller does
    // not pass it (a re-render must never drop the history-derived tokens).
    const hist = history ?? this.lastHistory;
    let model = '';
    try { model = (await this.host.api.get<{ model: string }>('/api/admin/provider')).model; } catch { /* footer is furniture */ }
    if (gen !== this.footerGen) return; // superseded while fetching
    // Context window display (2026-12-20): derived from the prompt
    // snapshot, the session history and the trail's token facts.
    // Extra reads are fail-isolated — absence hides the chip.
    const sessionId = this.currentId;
    // 0.93.0: the truthful usage line — model · 42k/512k ctx (8%) · cache
    // 87% · 1.2 s — from the trail's recorded ModelCallFacts. Best-effort:
    // a failed fetch leaves the old chars/4 estimate in place.
    const [promptRes, trailRes, usageRes] = await Promise.all([
      sessionId
        ? this.host.api.get<{ prompt: PromptSnapshot }>(`/api/sessions/${encodeURIComponent(sessionId)}/prompt`).catch(() => null)
        : Promise.resolve(null),
      this.host.api.get<{ records: TrailRecordLite[] }>('/api/trail?limit=200').catch(() => null),
      sessionId
        ? this.host.api.get<SessionUsage>(`/api/sessions/${encodeURIComponent(sessionId)}/usage`).catch(() => null)
        : Promise.resolve(null),
    ]);
    if (gen !== this.footerGen) return; // superseded while fetching
    const ctxInfo = sessionId
      ? buildContextInfo(sessionId, model, promptRes?.prompt ?? null, trailRes?.records ?? [], hist as ChatMsgLite[], usageRes)
      : null;
    // 2026-12-27: the footer is the model alone — context %, cache and
    // call time live in the context card (one place, no double display).
    footer.innerHTML = '';
    this.unbindContextOutside();
    const info = el('span', 'agent-footer-info', model || '');
    footer.appendChild(info);
    footer.appendChild(el('span', 'agent-footer-spacer'));
    // The chip rides the RIGHT cluster (before the buttons): in the routed
    // page the floating citizen overlaps the footer's left end.
    if (ctxInfo) {
      const display = buildContextDisplay(ctxInfo, this.contextOpen, {
        onToggle: (open) => {
          this.contextOpen = open;
          if (open) this.bindContextOutside(display.wrap, display);
          else this.unbindContextOutside();
        },
        onView: () => this.host.navigate('#/m/_core/admin?tab=Prompt'),
      });
      footer.appendChild(display.wrap);
      if (this.contextOpen) this.bindContextOutside(display.wrap, display);
    }
    const mk = (iconName: string, title: string, fn: () => void): HTMLButtonElement => {
      const b = el('button', 'agent-footer-btn') as HTMLButtonElement;
      b.type = 'button';
      b.title = title;
      b.setAttribute('aria-label', title);
      b.appendChild(icon(iconName));
      b.addEventListener('click', fn);
      return b;
    };
    footer.appendChild(mk('tune', 'Settings', () => this.host.navigate('#/m/_core/settings')));
    footer.appendChild(mk('info', 'About the agent', () => { void this.host.shell.openSettings('_core/agent-page', 'about'); }));
    footer.appendChild(mk('restart_alt', 'New session', () => {
      if (this.sending) return;
      this.setSession(null);
      if (this.els.select) this.els.select.value = '';
      this.showEmpty();
      void this.renderFooter();
    }));
  }

  /** Close the context popover on outside click or Escape. */
  private bindContextOutside(wrap: HTMLElement, display: { setOpen(open: boolean): void }): void {
    this.unbindContextOutside();
    const close = (): void => {
      display.setOpen(false);
      this.contextOpen = false;
      this.unbindContextOutside();
    };
    const onDown = (ev: MouseEvent): void => {
      if (!wrap.isConnected) { this.unbindContextOutside(); return; }
      if (ev.target instanceof Node && wrap.contains(ev.target)) return;
      close();
    };
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key === 'Escape') close();
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    this.contextCleanup = () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }

  private unbindContextOutside(): void {
    this.contextCleanup?.();
    this.contextCleanup = null;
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
    // scrolling up mid-turn un-pins; coming back to the bottom re-pins.
    let pinned = true;
    const nearBottom = (): boolean => scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 32;
    const follow = (): void => { if (pinned) scroll.scrollTop = scroll.scrollHeight; };
    const onScroll = (): void => { pinned = nearBottom(); };
    scroll.addEventListener('scroll', onScroll, { passive: true });
    scroll.scrollTop = scroll.scrollHeight;

    let textSeg: HTMLElement | null = null;
    let textBuf = '';
    let flushTimer: number | null = null;
    let thinkingSeg: HTMLElement | null = null;
    let thinkingBuf = '';
    let liveGroup: HTMLElement | null = null;
    let lastLiveCard: HTMLElement | null = null;
    let lastFlush = 0;
    const cardByCall = new Map<string, HTMLElement>();
    let turnSessionId: string | null = this.currentId;
    let errorShown = '';

    // The live preview renders markdown like the settled view does, but
    // THROTTLED: a full parse per SSE delta is quadratic (AUD-PERF-001) —
    // one render per ~140ms keeps the preview honest without the cost.
    const flushText = (): void => {
      flushTimer = null;
      lastFlush = Date.now();
      if (!textSeg) return;
      textSeg.replaceChildren(this.host.markdown.render(textBuf || ' '));
      follow();
    };
    const scheduleFlush = (): void => {
      const since = Date.now() - lastFlush;
      if (since >= 140) {
        if (flushTimer !== null) { clearTimeout(flushTimer); flushTimer = null; }
        flushText();
      } else if (flushTimer === null) {
        flushTimer = window.setTimeout(flushText, 140 - since);
      }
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
      // Explicit shell Space context (OS Item 4) first; localStorage stays a
      // compatibility fallback for older windows/deep links. The Space id is
      // sent once per turn; the engine injects its instructions exactly once.
      // Active-Space coordination (OS Item 5): a Space-mounted Agent uses its
      // own surface Space; route/citizen mounts read the one typed shell
      // active-Space snapshot, then the localStorage compatibility fallback.
      // The Agent never calls setActiveSpace — Spaces owns that claim.
      let spaceId: string | null = this.host.surface?.spaceId ?? null;
      if (!spaceId) { try { spaceId = this.host.shell.activeSpace()?.id ?? null; } catch { /* older host */ } }
      if (!spaceId) { try { spaceId = localStorage.getItem('ca2-space'); } catch { /* private mode */ } }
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
            scheduleFlush();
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
            follow(); // pinned-gated (2026-12-27): reasoning used to yank the reader down
          } else if (evt.type === 'dispatch-start') {
            // Close the current text run before the card: flush what is
            // buffered, then start a fresh run after the card.
            if (flushTimer !== null) { clearTimeout(flushTimer); flushTimer = null; }
            flushText();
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
    if (flushTimer !== null) { clearTimeout(flushTimer); flushTimer = null; }
    // A reader who scrolled away mid-turn keeps their place across the
    // settle re-render (2026-12-27).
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
    scroll.scrollTop = scroll.scrollHeight;
    this.onSettled?.();
    this.emit('_core.agent.settled', { sessionId: turnSessionId });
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
    this.onBusy?.(sending);
    this.onChange?.();
  }

  dispose(): void {
    this.unbindContextOutside();
    this.contextsCleanup?.();
    this.contextsCleanup = null;
    window.removeEventListener('ca:shell-registry-changed', this.onRegistryChange);
    this.abortCtl?.abort();
  }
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
    agentContext: root.querySelector('#agent-context') as HTMLElement | null,
  };
}

export function createStore(host: ModuleHostApi): ModuleStore {
  let surface: ChatSurface | null = null;
  let cleanupCitizen: (() => void) | null = null;
  let unsubs: (() => void)[] = [];
  let live = false;
  let mountKind: 'route' | 'citizen' = 'citizen';
  let offActive: (() => void) | null = null;
  const instanceId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

  const isActive = (): boolean => {
    try { return host.shell.activeApp()?.id === host.moduleId; } catch { return false; }
  };
  const ownsCommand = (): boolean => (isActive() ? mountKind === 'route' : mountKind === 'citizen');

  function publishContext(): void {
    if (!live || !surface || !isActive()) return;
    const summary = `Agent — ${surface.sessionId ? 'conversation open' : 'new conversation'}${surface.busy ? ', working…' : ', ready.'}`;
    void host.shell.publishContext('agent', {
      summary,
      actions: ['open', 'new-session', 'refresh'],
    }).then((ok) => {
      if (ok && (!live || !isActive())) host.shell.clearContext('agent');
    });
  }
  const onActive = (): void => {
    if (isActive()) publishContext();
    else if (live) host.shell.clearContext('agent');
  };

  return {
    async mount(stageEl) {
      live = true;
      const els = surfaceEls(stageEl);
      if (!els) { live = false; return; }
      mountKind = stageEl.querySelector('.agent-root') ? 'route' : 'citizen';
      surface = new ChatSurface(host, els);
      surface.instanceId = instanceId;
      surface.onChange = () => { if (isActive()) publishContext(); };
      const cluster = stageEl.querySelector('#citizen-cluster');
      if (cluster) cleanupCitizen = setupCitizen(host, surface, stageEl, cluster as HTMLElement);
      // Cross-mount sync: the routed page and the citizen are two surfaces
      // of ONE conversation over window events. A session chosen or a turn
      // settled in one is reflected in the other without a reload.
      unsubs = [
        host.events.on('_core.agent.session', (detail) => {
          const d = detail as { sessionId?: string | null; source?: string } | null;
          if (!surface || d?.source === instanceId) return;
          surface.adoptSession(d?.sessionId ?? null);
          if (!surface.busy) void surface.resync();
        }),
        host.events.on('_core.agent.settled', (detail) => {
          const d = detail as { sessionId?: string | null; source?: string } | null;
          if (!surface || d?.source === instanceId) return;
          if (surface.busy) return;
          if (d?.sessionId) surface.adoptSession(d.sessionId);
          void surface.resync();
        }),
        host.events.on('agent.open-beside', () => {
          void host.shell.openApp(host.moduleId, { mode: 'beside' });
        }),
        host.events.on('agent.new-session', () => {
          if (surface && ownsCommand()) surface.startNewSession();
        }),
        host.events.on('agent.refresh', () => {
          if (!surface || !ownsCommand()) return;
          void surface.resync();
          void surface.renderContexts();
        }),
      ];
      offActive = host.shell.onActiveApp(onActive);
      await surface.init();
      surface.onSettled?.(); // let the citizen bubble reflect the loaded history
      if (isActive()) publishContext();
    },
    unmount() {
      live = false;
      offActive?.();
      offActive = null;
      for (const u of unsubs) { try { u(); } catch { /* ignore */ } }
      unsubs = [];
      cleanupCitizen?.();
      cleanupCitizen = null;
      surface?.dispose();
      surface = null;
      host.shell.clearContext('agent');
    },
  };
}

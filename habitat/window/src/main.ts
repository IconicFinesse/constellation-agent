// CA 2.0 window — Step 2: the chat surface.
// The transcript is a projection of the session record. Live stream deltas
// are a preview painted into a scratch bubble; when a turn ends, the thread
// re-renders from the record (settled state wins, mismatches self-heal).
import { getToken, setToken, getHealth, listSessions, getSession, setup, login, Session, listHolds, decideHold, HoldItem, getProvider, setProviderKey, testCall, getTrail, TrailRecord } from './api.js';
import { streamChat, ChatEvent } from './chat.js';

const app = document.getElementById('app') as HTMLDivElement;

function el(tag: string, cls: string, text?: string): HTMLElement {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/* ---------------- sign-in (Step 1) ---------------- */

async function renderSignIn(): Promise<void> {
  app.innerHTML = '';
  const health = await getHealth().catch(() => null);
  const configured = health?.authConfigured ?? true;
  const box = el('div', 'signin');
  box.appendChild(el('h1', '', 'Constellation Agent'));
  box.appendChild(el('p', '', configured ? 'Sign in to your agent.' : 'First run — create the admin password.'));
  const form = document.createElement('form');
  const pw = document.createElement('input');
  pw.type = 'password';
  pw.placeholder = 'Admin password';
  pw.autocomplete = configured ? 'current-password' : 'new-password';
  const btn = el('button', 'primary', configured ? 'Sign in' : 'Set password') as HTMLButtonElement;
  btn.type = 'submit';
  const err = el('div', 'err');
  form.append(pw, btn, err);
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    err.textContent = '';
    try {
      if (configured) await login(pw.value);
      else await setup(pw.value);
      await renderShell();
    } catch {
      err.textContent = 'That did not work — check the password and try again.';
    }
  });
  box.appendChild(form);
  app.appendChild(box);
  pw.focus();
}

/* ---------------- shell + chat (Step 2) ---------------- */

let currentId: string | null = null;
let sending = false;

async function renderShell(): Promise<void> {
  app.innerHTML = '';
  currentId = null;
  sending = false;
  const shell = el('div', 'shell');
  const top = el('div', 'topbar');
  top.appendChild(el('span', 'title', 'Constellation Agent'));
  top.appendChild(el('span', 'spacer'));
  const health = await getHealth().catch(() => null);
  if (health) top.appendChild(el('span', 'who', `engine ${health.image}`));
  const chatBtn = el('button', 'view-btn active', 'Chat') as HTMLButtonElement;
  const holdsBtn = el('button', 'view-btn', 'Approvals') as HTMLButtonElement;
  const badge = el('span', 'badge hidden', '0');
  holdsBtn.appendChild(badge);
  const trailBtn = el('button', 'view-btn', 'Trail') as HTMLButtonElement;
  const settingsBtn = el('button', 'view-btn', 'Settings') as HTMLButtonElement;
  top.append(chatBtn, holdsBtn, trailBtn, settingsBtn);
  const out = el('button', '', 'Sign out') as HTMLButtonElement;
  out.addEventListener('click', () => { setToken(null); void renderSignIn(); });
  top.appendChild(out);
  shell.appendChild(top);

  const body = el('div', 'body');
  const side = el('aside', 'sidebar');
  const newBtn = el('button', 'primary new-session', '+ New session') as HTMLButtonElement;
  side.appendChild(newBtn);
  side.appendChild(el('h2', '', 'Sessions'));
  const list = el('div', '');
  side.appendChild(list);

  const mainCol = el('main', 'maincol');
  const scroll = el('div', 'thread-scroll');
  const thread = el('div', 'thread');
  scroll.appendChild(thread);
  const composer = el('div', 'composer');
  const input = document.createElement('textarea');
  input.rows = 2;
  input.placeholder = 'Message your agent…';
  const sendBtn = el('button', 'primary', 'Send') as HTMLButtonElement;
  const stopBtn = el('button', 'stop hidden', 'Stop') as HTMLButtonElement;
  composer.append(input, sendBtn, stopBtn);
  const holdsPanel = el('div', 'holds-panel hidden');
  const trailPanel = el('div', 'holds-panel hidden');
  const settingsPanel = el('div', 'holds-panel hidden');
  mainCol.append(scroll, composer, holdsPanel, trailPanel, settingsPanel);
  body.append(side, mainCol);
  shell.appendChild(body);
  app.appendChild(shell);

  /* ---- view switching: chat / approvals / trail / settings ---- */
  type ViewName = 'chat' | 'holds' | 'trail' | 'settings';
  let currentView: ViewName = 'chat';
  const viewBtns: Record<ViewName, HTMLButtonElement> = { chat: chatBtn, holds: holdsBtn, trail: trailBtn, settings: settingsBtn };
  const showView = (name: ViewName) => {
    currentView = name;
    for (const k of Object.keys(viewBtns) as ViewName[]) viewBtns[k].classList.toggle('active', k === name);
    scroll.classList.toggle('hidden', name !== 'chat');
    composer.classList.toggle('hidden', name !== 'chat');
    holdsPanel.classList.toggle('hidden', name !== 'holds');
    trailPanel.classList.toggle('hidden', name !== 'trail');
    settingsPanel.classList.toggle('hidden', name !== 'settings');
    if (name === 'holds') void renderHolds();
    if (name === 'trail') void renderTrail();
    if (name === 'settings') void renderSettings();
  };
  chatBtn.addEventListener('click', () => showView('chat'));
  holdsBtn.addEventListener('click', () => showView('holds'));
  trailBtn.addEventListener('click', () => showView('trail'));
  settingsBtn.addEventListener('click', () => showView('settings'));

  /* ---- approvals queue (Step 3): same holds, two views — here and inline ---- */
  const fmtWait = (sinceTs: number) => {
    const s = Math.max(0, Math.floor((Date.now() - sinceTs) / 1000));
    return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
  };
  const argsSummary = (h: HoldItem): string => {
    if (typeof h.args.path === 'string') return h.args.path;
    const keys = Object.keys(h.args);
    return keys.length ? keys.map((k) => `${k}: ${String(h.args[k]).slice(0, 40)}`).join(' · ') : '(no arguments)';
  };
  const renderHolds = async () => {
    let holds: HoldItem[] = [];
    try { holds = (await listHolds()).holds; } catch { /* badge stays as-is */ }
    badge.textContent = String(holds.length);
    badge.classList.toggle('hidden', holds.length === 0);
    if (currentView !== 'holds') return;
    holdsPanel.innerHTML = '';
    holdsPanel.appendChild(el('h2', 'panel-title', 'Approvals queue'));
    if (holds.length === 0) holdsPanel.appendChild(el('p', 'note', 'Nothing is waiting on you. When the agent reaches for a gated tool, it parks here — and in the transcript — until you decide.'));
    for (const h of holds) {
      const card = el('div', 'hold-card');
      card.appendChild(el('div', 'hold-name', `⏸ ${h.name}`));
      card.appendChild(el('div', 'hold-meta', `${argsSummary(h)}`));
      card.appendChild(el('div', 'hold-meta', `session ${h.sessionId} · waiting ${fmtWait(h.sinceTs)}`));
      const row = el('div', 'hold-actions');
      const approve = el('button', 'primary', 'Approve') as HTMLButtonElement;
      const deny = el('button', 'danger', 'Deny') as HTMLButtonElement;
      const act = async (decision: 'approved' | 'denied') => {
        approve.disabled = true; deny.disabled = true;
        try { await decideHold(h.callId, decision); } catch { /* refresh shows the truth */ }
        void renderHolds();
      };
      approve.addEventListener('click', () => void act('approved'));
      deny.addEventListener('click', () => void act('denied'));
      row.append(approve, deny);
      card.appendChild(row);
      holdsPanel.appendChild(card);
    }
  };
  void renderHolds();
  window.setInterval(() => { if (getToken()) void renderHolds(); }, 2500);

  /* ---- trail viewer (Step 5): the diagnostics seed — records, not vibes ---- */
  const renderTrail = async () => {
    trailPanel.innerHTML = '';
    trailPanel.appendChild(el('h2', 'panel-title', 'Trail — every turn, as recorded'));
    const controls = el('div', 'trail-controls');
    const refresh = el('button', '', 'Refresh') as HTMLButtonElement;
    refresh.addEventListener('click', () => void renderTrail());
    controls.appendChild(refresh);
    trailPanel.appendChild(controls);
    let records: TrailRecord[] = [];
    try { records = (await getTrail(60)).records; } catch { /* surfaced below */ }
    const finished = records.filter((r) => r.state === 'finished');
    const started = new Map(records.filter((r) => r.state === 'started').map((r) => [r.turnId, r]));
    if (finished.length === 0) trailPanel.appendChild(el('p', 'note', 'No finished turns recorded yet.'));
    for (const rec of [...finished].sort((a, b) => b.startedTs - a.startedTs)) {
      started.delete(rec.turnId);
      const row = el('div', 'trail-row');
      const head = el('button', 'trail-head');
      const when = new Date(rec.startedTs).toLocaleTimeString();
      const dur = rec.endedTs ? `${((rec.endedTs - rec.startedTs) / 1000).toFixed(1)}s` : '—';
      const calls = rec.steps.filter((s) => s.kind === 'assistant-turn' && s.call);
      const tokens = calls.reduce((n, s) => n + (s.call?.promptTokens ?? 0), 0);
      head.appendChild(el('span', `outcome ${rec.outcome ?? ''}`, rec.outcome ?? '?'));
      head.appendChild(el('span', 'trail-meta', `${when} · ${dur} · ${rec.iterations} call${rec.iterations === 1 ? '' : 's'} · ${tokens} prompt tokens · session ${rec.sessionId.slice(-6)}`));
      const detail = el('div', 'trail-detail hidden');
      detail.appendChild(el('div', 'trail-meta', `prefix ${rec.prefixDigest} · model ${rec.model} · turn ${rec.turnId}`));
      for (const s of rec.steps) {
        const line = s.kind === 'assistant-turn' && s.call
          ? `call — TTFT ${s.call.ttftMs ?? '—'}ms · gen ${s.call.generationMs ?? '—'}ms · prompt ${s.call.promptTokens ?? '—'} (cached ${s.call.cachedTokens ?? '—'}) · completion ${s.call.completionTokens ?? '—'}`
          : `${s.kind}${s.tool ? ' ' + s.tool : ''}${s.status ? ' — ' + s.status : ''}${s.durationMs !== undefined ? ` · ${s.durationMs}ms` : ''}${s.sandboxTaskId ? ` · sandbox ${s.sandboxTaskId} exit ${s.sandboxExitCode}` : ''}`;
        detail.appendChild(el('div', 'trail-step', line));
      }
      head.addEventListener('click', () => detail.classList.toggle('hidden'));
      row.append(head, detail);
      trailPanel.appendChild(row);
    }
    for (const rec of started.values()) {
      const row = el('div', 'trail-row');
      row.appendChild(el('div', 'trail-meta', `⚠ started ${new Date(rec.startedTs).toLocaleTimeString()} · session ${rec.sessionId.slice(-6)} · no finished record — a turn in progress, or the stall signature`));
      trailPanel.appendChild(row);
    }
  };

  /* ---- settings (Step 5, P2-D2 scope: provider + model) ---- */
  const renderSettings = async () => {
    settingsPanel.innerHTML = '';
    settingsPanel.appendChild(el('h2', 'panel-title', 'Settings'));
    const card = el('div', 'settings-card');
    const healthNow = await getHealth().catch(() => null);
    card.appendChild(el('div', 'hold-meta', `Engine: ${healthNow ? `${healthNow.image} · phase ${healthNow.phase} step ${healthNow.step}` : 'unreachable'}`));
    let prov: Awaited<ReturnType<typeof getProvider>> | null = null;
    try { prov = await getProvider(); } catch { /* below */ }
    const status = el('div', 'hold-meta', prov ? (prov.configured ? `Provider: configured — ${prov.host} · model ${prov.model}` : `Provider: not configured — ${prov.host} · model ${prov.model}`) : 'Provider: status unavailable');
    card.appendChild(status);
    const form = document.createElement('form');
    form.className = 'key-form';
    const keyInput = document.createElement('input');
    keyInput.type = 'password';
    keyInput.placeholder = 'Synthetic API key (stored on the server only, never shown again)';
    const saveBtn = el('button', 'primary', 'Save key') as HTMLButtonElement;
    saveBtn.type = 'submit';
    const keyMsg = el('div', 'hold-meta');
    form.append(keyInput, saveBtn, keyMsg);
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      try {
        await setProviderKey(keyInput.value.trim());
        keyInput.value = '';
        keyMsg.textContent = 'Key saved.';
        void renderSettings();
      } catch { keyMsg.textContent = 'Key refused — check it and try again.'; }
    });
    card.appendChild(form);
    const testRow = el('div', 'key-form');
    const testInput = document.createElement('input');
    testInput.type = 'text';
    testInput.placeholder = 'Test prompt';
    testInput.value = 'Say hello in one short sentence.';
    const testBtn = el('button', '', 'Run test call') as HTMLButtonElement;
    const testOut = el('div', 'hold-meta');
    testBtn.addEventListener('click', async () => {
      testOut.textContent = 'Calling…';
      try {
        const r = await testCall(testInput.value);
        testOut.textContent = `Reply: ${r.content} · TTFT ${r.facts.ttftMs ?? '—'}ms · prompt ${r.facts.promptTokens ?? '—'} tokens · prefix ${r.prefixDigest}`;
      } catch { testOut.textContent = 'Test call failed — is a key configured?'; }
    });
    testRow.append(testInput, testBtn);
    card.append(testRow, testOut);
    settingsPanel.appendChild(card);
  };

  const showEmpty = () => {
    thread.innerHTML = '';
    thread.appendChild(el('div', 'empty', 'A blank page, a working engine. Say the first thing.'));
  };
  newBtn.addEventListener('click', () => {
    if (sending) return;
    currentId = null;
    list.querySelectorAll('.session-item').forEach((n) => n.classList.remove('active'));
    showEmpty();
    input.focus();
  });

  const refreshList = async () => {
    list.innerHTML = '';
    let sessions: string[] = [];
    try { sessions = (await listSessions()).sessions; } catch { /* leave empty */ }
    if (sessions.length === 0) list.appendChild(el('p', 'note', 'No sessions yet.'));
    for (const id of sessions) {
      const item = el('button', 'session-item') as HTMLButtonElement;
      if (id === currentId) item.classList.add('active');
      item.appendChild(el('div', '', id));
      item.appendChild(el('div', 'sid', 'session record'));
      item.addEventListener('click', () => {
        if (sending) return;
        currentId = id;
        list.querySelectorAll('.session-item').forEach((n) => n.classList.remove('active'));
        item.classList.add('active');
        void renderHistory(thread, id);
      });
      list.appendChild(item);
    }
  };
  await refreshList();
  showEmpty();

  let abortCtl: AbortController | null = null;
  stopBtn.addEventListener('click', () => abortCtl?.abort());

  const doSend = async () => {
    const text = input.value.trim();
    if (!text || sending) return;
    sending = true;
    input.value = '';
    sendBtn.classList.add('hidden');
    stopBtn.classList.remove('hidden');

    // Preview: the user's bubble + a live scratch turn. Neither is the record;
    // both are replaced by the settled render when the turn ends.
    thread.querySelector('.empty')?.remove();
    const userBox = el('div', 'msg user');
    userBox.appendChild(el('div', 'role', 'user'));
    userBox.appendChild(document.createTextNode(text));
    thread.appendChild(userBox);
    const live = el('div', 'msg assistant live');
    const chips = el('div', 'chips');
    const liveText = el('div', 'live-text');
    live.append(chips, liveText);
    thread.appendChild(live);
    scroll.scrollTop = scroll.scrollHeight;

    let deltaBuf = '';
    let rafPending = false;
    const flush = () => {
      rafPending = false;
      liveText.textContent = deltaBuf;
      scroll.scrollTop = scroll.scrollHeight;
    };
    const chipByCall = new Map<string, HTMLElement>();
    const holdChipByCall = new Map<string, HTMLElement>();
    let turnSessionId: string | null = currentId;
    let errorShown = '';

    abortCtl = new AbortController();
    await streamChat(text, currentId, {
      onEvent: (evt: ChatEvent) => {
        if (evt.type === 'turn-start' && typeof evt.sessionId === 'string') turnSessionId = evt.sessionId;
        else if (evt.type === 'delta' && typeof evt.text === 'string') {
          deltaBuf += evt.text;
          if (!rafPending) { rafPending = true; requestAnimationFrame(flush); }
        } else if (evt.type === 'dispatch-start') {
          const chip = el('span', 'chip', `⏳ ${String(evt.name ?? 'tool')}…`);
          chips.appendChild(chip);
          if (typeof evt.callId === 'string') chipByCall.set(evt.callId, chip);
        } else if (evt.type === 'dispatch') {
          const chip = (typeof evt.callId === 'string' && chipByCall.get(evt.callId)) || el('span', 'chip');
          chip.textContent = `${evt.ok ? '✓' : '✗'} ${String(evt.name ?? 'tool')}`;
          chip.classList.add(evt.ok ? 'ok' : 'bad');
          if (!chip.parentElement) chips.appendChild(chip);
        } else if (evt.type === 'hold') {
          const chip = el('span', 'chip held');
          const label = el('span', '', `⏸ held for approval: ${String(evt.name ?? 'tool')} `);
          const okBtn = el('button', 'chip-btn', 'Approve') as HTMLButtonElement;
          const noBtn = el('button', 'chip-btn', 'Deny') as HTMLButtonElement;
          const callId = String(evt.callId ?? '');
          const decide = async (decision: 'approved' | 'denied') => {
            okBtn.disabled = true; noBtn.disabled = true;
            try { await decideHold(callId, decision); } catch { /* the trail will say */ }
          };
          okBtn.addEventListener('click', () => void decide('approved'));
          noBtn.addEventListener('click', () => void decide('denied'));
          chip.append(label, okBtn, noBtn);
          chips.appendChild(chip);
          if (callId) holdChipByCall.set(callId, chip);
          scroll.scrollTop = scroll.scrollHeight;
          void renderHolds();
        } else if (evt.type === 'hold-released') {
          const chip = typeof evt.callId === 'string' ? holdChipByCall.get(evt.callId) : undefined;
          if (chip) {
            chip.classList.remove('held');
            chip.classList.add(evt.decision === 'approved' ? 'ok' : 'bad');
            chip.textContent = `${evt.decision === 'approved' ? '✓ approved' : '✗ denied'}: ${String(evt.name ?? 'tool')}`;
          }
          void renderHolds();
        } else if (evt.type === 'turn-error') {
          errorShown = String(evt.error ?? 'the turn failed');
        }
      },
      onError: (m) => { errorShown = m; },
    }, abortCtl.signal);
    abortCtl = null;

    sending = false;
    sendBtn.classList.remove('hidden');
    stopBtn.classList.add('hidden');
    // Settled state wins: re-render from the record.
    if (turnSessionId) {
      currentId = turnSessionId;
      await renderHistory(thread, turnSessionId);
      await refreshList();
    } else {
      live.remove();
      userBox.remove();
    }
    if (errorShown) {
      const box = el('div', 'error-box', `⚠ ${errorShown}`);
      thread.appendChild(box);
    }
    scroll.scrollTop = scroll.scrollHeight;
    input.focus();
  };
  sendBtn.addEventListener('click', () => void doSend());
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); void doSend(); }
  });
}

async function renderHistory(thread: HTMLElement, id: string): Promise<void> {
  thread.innerHTML = '';
  let session: Session;
  try {
    session = (await getSession(id)).session;
  } catch {
    thread.appendChild(el('div', 'empty', 'Could not load that session record.'));
    return;
  }
  if (session.history.length === 0) thread.appendChild(el('div', 'empty', 'This session has no messages yet.'));
  for (const msg of session.history) {
    if (msg.role === 'tool') {
      thread.appendChild(el('div', 'msg tool', `tool result — ${msg.content.slice(0, 280)}`));
      continue;
    }
    if (msg.role !== 'user' && msg.role !== 'assistant') continue;
    const box = el('div', `msg ${msg.role}`);
    box.appendChild(el('div', 'role', msg.role));
    box.appendChild(document.createTextNode(msg.content));
    if (msg.tool_calls?.length) {
      box.appendChild(el('div', 'role', `→ ${msg.tool_calls.map((t) => t.function.name).join(', ')}`));
    }
    thread.appendChild(box);
  }
}

async function boot(): Promise<void> {
  if (getToken()) {
    try {
      await listSessions();
      await renderShell();
      return;
    } catch {
      setToken(null);
    }
  }
  await renderSignIn();
}

void boot();

import type { ModuleHostApi, ModuleStore } from 'ca:host';

// The agent module's store — the chat surface, ported from the Phase 2
// shell (Phase 2B Step 6). The discipline is unchanged: the stream is a
// preview painted into a scratch bubble; when the turn ends, the thread
// re-renders from the session record (settled state wins). Tool chips
// read the backend's TYPED event fields (tool / status / approved) — the
// contract pinned by the Step 7 fix; never the old name/ok/decision.

interface ChatEvent { type: string; sessionId?: string; text?: string; tool?: string; callId?: string; status?: string; approved?: boolean; error?: string }
interface ChatMsg { role: string; content: string; tool_calls?: { function: { name: string } }[] }

function el(tag: string, cls: string, text?: string): HTMLElement {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** Parse an SSE buffer into complete events; returns the remainder. */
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

export function createStore(host: ModuleHostApi): ModuleStore {
  let root: HTMLElement | null = null;
  let thread: HTMLElement | null = null;
  let scroll: HTMLElement | null = null;
  let input: HTMLTextAreaElement | null = null;
  let sendBtn: HTMLButtonElement | null = null;
  let stopBtn: HTMLButtonElement | null = null;
  let select: HTMLSelectElement | null = null;
  let currentId: string | null = null;
  let sending = false;
  let abortCtl: AbortController | null = null;

  function showEmpty(): void {
    if (!thread) return;
    thread.innerHTML = '';
    thread.appendChild(el('div', 'empty', 'A blank page, a working engine. Say the first thing.'));
  }

  async function renderHistory(id: string): Promise<void> {
    if (!thread || !scroll) return;
    thread.innerHTML = '';
    let history: ChatMsg[] = [];
    try {
      const { session } = await host.api.get<{ session: { history: ChatMsg[] } }>(`/api/sessions/${encodeURIComponent(id)}`);
      history = session.history;
    } catch {
      thread.appendChild(el('div', 'empty', 'Could not load that session record.'));
      return;
    }
    if (!history.length) thread.appendChild(el('div', 'empty', 'This session has no messages yet.'));
    for (const msg of history) {
      if (msg.role === 'tool') {
        thread.appendChild(el('div', 'msg tool', `tool result — ${msg.content.slice(0, 280)}`));
        continue;
      }
      if (msg.role !== 'user' && msg.role !== 'assistant') continue;
      const box = el('div', `msg ${msg.role}`);
      box.appendChild(el('div', 'role', msg.role));
      box.appendChild(document.createTextNode(msg.content));
      if (msg.tool_calls?.length) box.appendChild(el('div', 'role', `→ ${msg.tool_calls.map((t) => t.function.name).join(', ')}`));
      thread.appendChild(box);
    }
    scroll.scrollTop = scroll.scrollHeight;
  }

  async function refreshSessions(selectId?: string): Promise<void> {
    if (!select) return;
    let sessions: string[] = [];
    try { sessions = (await host.api.get<{ sessions: string[] }>('/api/sessions')).sessions; } catch { /* leave as-is */ }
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
    select.value = selectId ?? currentId ?? '';
  }

  async function doSend(): Promise<void> {
    if (!input || !thread || !scroll || !sendBtn || !stopBtn) return;
    const text = input.value.trim();
    if (!text || sending) return;
    sending = true;
    input.value = '';
    sendBtn.classList.add('hidden');
    stopBtn.classList.remove('hidden');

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
      if (scroll) scroll.scrollTop = scroll.scrollHeight;
    };
    const chipByCall = new Map<string, HTMLElement>();
    const holdChipByCall = new Map<string, HTMLElement>();
    let turnSessionId: string | null = currentId;
    let errorShown = '';

    abortCtl = new AbortController();
    let sseBuffer = '';
    try {
      // The current space (set by the spaces module) rides the turn so
      // its instructions reach the engine's transient context (Phase 3).
      let spaceId: string | null = null;
      try { spaceId = localStorage.getItem('ca2-space'); } catch { /* private mode */ }
      let benchId: string | null = null;
      try { benchId = localStorage.getItem('ca2-bench'); } catch { /* private mode */ }
      const payload: Record<string, unknown> = { message: text };
      if (currentId) payload.sessionId = currentId;
      if (spaceId) payload.spaceId = spaceId;
      if (benchId) payload.benchId = benchId;
      await host.api.stream('/api/chat', payload, (chunk) => {
        sseBuffer += chunk;
        sseBuffer = parseSse(sseBuffer, (evt) => {
          if (evt.type === 'turn-start' && typeof evt.sessionId === 'string') turnSessionId = evt.sessionId;
          else if (evt.type === 'delta' && typeof evt.text === 'string') {
            deltaBuf += evt.text;
            if (!rafPending) { rafPending = true; requestAnimationFrame(flush); }
          } else if (evt.type === 'dispatch-start') {
            const chip = el('span', 'chip', `⏳ ${evt.tool ?? 'tool'}…`);
            chips.appendChild(chip);
            if (evt.callId) chipByCall.set(evt.callId, chip);
          } else if (evt.type === 'dispatch') {
            const chip = (evt.callId && chipByCall.get(evt.callId)) || el('span', 'chip');
            chip.textContent = `${evt.status === 'ok' ? '✓' : '✗'} ${evt.tool ?? 'tool'}`;
            chip.classList.add(evt.status === 'ok' ? 'ok' : 'bad');
            if (!chip.parentElement) chips.appendChild(chip);
          } else if (evt.type === 'hold') {
            const chip = el('span', 'chip held');
            const label = el('span', '', `⏸ held for approval: ${evt.tool ?? 'tool'} `);
            const okBtn = el('button', 'chip-btn', 'Approve') as HTMLButtonElement;
            const noBtn = el('button', 'chip-btn', 'Deny') as HTMLButtonElement;
            const callId = evt.callId ?? '';
            const decide = async (approved: boolean) => {
              okBtn.disabled = true; noBtn.disabled = true;
              try { await host.api.post(`/api/holds/${encodeURIComponent(callId)}/decide`, { approved }); } catch { /* the trail will say */ }
            };
            okBtn.addEventListener('click', () => void decide(true));
            noBtn.addEventListener('click', () => void decide(false));
            chip.append(label, okBtn, noBtn);
            chips.appendChild(chip);
            if (callId) holdChipByCall.set(callId, chip);
            if (scroll) scroll.scrollTop = scroll.scrollHeight;
          } else if (evt.type === 'hold-released') {
            const chip = evt.callId ? holdChipByCall.get(evt.callId) : undefined;
            if (chip) {
              chip.classList.remove('held');
              chip.classList.add(evt.approved ? 'ok' : 'bad');
              chip.textContent = `${evt.approved ? '✓ approved' : '✗ denied'}: ${evt.tool ?? 'tool'}`;
            }
          } else if (evt.type === 'turn-error') {
            errorShown = evt.error ?? 'the turn failed';
          }
        });
      }, abortCtl.signal);
    } catch (err) {
      if ((err as Error).name !== 'AbortError') errorShown = 'The stream broke — check the trail for the record.';
    }
    abortCtl = null;

    sending = false;
    sendBtn.classList.remove('hidden');
    stopBtn.classList.add('hidden');
    if (turnSessionId) {
      currentId = turnSessionId;
      await renderHistory(turnSessionId);
      await refreshSessions(turnSessionId);
    } else {
      live.remove();
      userBox.remove();
    }
    if (errorShown) thread.appendChild(el('div', 'error-box', `⚠ ${errorShown}`));
    scroll.scrollTop = scroll.scrollHeight;
    input.focus();
  }

  return {
    async mount(stageEl) {
      root = stageEl;
      thread = stageEl.querySelector('#agent-thread');
      scroll = stageEl.querySelector('#agent-scroll');
      input = stageEl.querySelector('#agent-input');
      sendBtn = stageEl.querySelector('#agent-send');
      stopBtn = stageEl.querySelector('#agent-stop');
      select = stageEl.querySelector('#agent-session-select');
      const newBtn = stageEl.querySelector('#agent-new') as HTMLButtonElement | null;
      sendBtn?.addEventListener('click', () => void doSend());
      stopBtn?.addEventListener('click', () => abortCtl?.abort());
      input?.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); void doSend(); }
      });
      newBtn?.addEventListener('click', () => {
        if (sending) return;
        currentId = null;
        if (select) select.value = '';
        showEmpty();
        input?.focus();
      });
      select?.addEventListener('change', () => {
        if (sending || !select) return;
        currentId = select.value || null;
        if (currentId) void renderHistory(currentId);
        else showEmpty();
      });
      await refreshSessions();
      if (currentId) await renderHistory(currentId);
      else showEmpty();
    },
    unmount() {
      abortCtl?.abort();
      root = null; thread = null; scroll = null; input = null;
      sendBtn = null; stopBtn = null; select = null;
      sending = false;
    },
  };
}

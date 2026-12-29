// Context window display helpers (2026-12-20, L1 fork).
//
// Everything here derives from the records — nothing is invented:
//   - the session's latest prompt snapshot (sections + chars/4 token
//     estimates) gives the breakdown of everything except the tool
//     schemas and request-template overhead, which are not in the
//     snapshot;
//   - the live session history gives the growth since the snapshot
//     (also counting tool-call arguments, which the snapshot's history
//     section did not count);
//   - the trail's FIRST assistant-turn call of the snapshot's turn
//     gives the real prompt size the provider charged for that call,
//     so tool schemas + template overhead = first call prompt −
//     (snapshot sections excluding history) − our history estimate at
//     snapshot time;
//   - the trail's last usage-bearing call of the session's most recent
//     finished turn gives the "Latest run" In / Out / Cached line.
// A figure the records do not carry renders as "—".
//
// Window size: a small known-model table (Gemini 1M, Claude 200k, the
// rest 128k — the DeepSeek-class model this habitat runs on). The
// browser may override it with localStorage 'ca2-context-window'
// (a number of tokens), no UI required.

interface PromptSection { name: string; chars: number; tokens: number }
export interface PromptSnapshot { ts: number; turnId: string; model: string; prefixDigest: string; totalTokens: number; sections: PromptSection[] }

export interface ChatMsgLite {
  role: string;
  content?: string;
  tool_calls?: { id?: string; function?: { name?: string; arguments?: string } }[];
  attachments?: unknown[];
  tool_call_id?: string;
}

interface TrailCall { promptTokens?: number | null; cachedTokens?: number | null; completionTokens?: number | null }
interface TrailStep { kind: string; call?: TrailCall }
export interface TrailRecordLite { turnId: string; sessionId: string; state: string; steps: TrailStep[] }

export interface ContextCategory { key: string; label: string; color: string; tokens: number | null }
export interface ContextLatest { inTok: number | null; outTok: number | null; cachedTok: number | null; cachePct?: number | null; callMs?: number | null }
export interface ContextInfo { used: number; window: number; pct: number; cats: ContextCategory[]; latest: ContextLatest | null }

/** The session usage the backend reports (0.93.0) — the real configured
 *  context window and the last call's facts. Optional: the card falls back
 *  to its own guesses when the API is silent. */
export interface ContextUsage {
  contextWindow?: number;
  lastCall?: { promptTokens?: number | null; cachedTokens?: number | null; completionTokens?: number | null; ttftMs?: number | null; generationMs?: number | null } | null;
}

const DEFAULT_WINDOW = 128_000;
const WINDOWS: [RegExp, number][] = [
  [/gemini/i, 1_000_000],
  [/claude/i, 200_000],
];

export function contextWindowFor(model: string): number {
  try {
    const override = Number(localStorage.getItem('ca2-context-window'));
    if (Number.isFinite(override) && override >= 1000) return Math.round(override);
  } catch { /* private mode */ }
  for (const [re, n] of WINDOWS) if (re.test(model)) return n;
  return DEFAULT_WINDOW;
}

/** "60.1k", "128k", "996" — the picture's own compact shapes. */
export function fmtTokens(n: number): string {
  if (n >= 100_000) return `${Math.round(n / 1000)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  return String(Math.max(0, Math.round(n)));
}

function msgEstTokens(m: ChatMsgLite): number {
  let n = Math.round((m.content?.length ?? 0) / 4);
  if (m.tool_calls?.length) {
    for (const c of m.tool_calls) {
      n += Math.round(((c.function?.name?.length ?? 0) + (c.function?.arguments?.length ?? 0)) / 4);
    }
  }
  return n;
}

export function estimateHistoryTokens(msgs: ChatMsgLite[]): number {
  let n = 0;
  for (const m of msgs) n += msgEstTokens(m);
  return n;
}

/** The categories, in bar/legend order: the picture's five + Memory. */
const CATS: { key: string; label: string; color: string }[] = [
  { key: 'messages', label: 'Messages & other', color: '#4d8dff' },
  { key: 'workspace', label: 'Workspace files', color: '#ff4d5a' },
  { key: 'tools', label: 'Tool schemas', color: '#35d07f' },
  { key: 'skills', label: 'Skills catalog', color: '#f5a524' },
  { key: 'memory', label: 'Memory', color: '#38d6c9' },
  { key: 'system', label: 'System instructions', color: '#8b929e' },
];

function sectionKey(name: string): string {
  if (/^Stable prefix/i.test(name)) return 'system';
  if (/^skills catalog/i.test(name)) return 'skills';
  if (/^memory:/i.test(name)) return 'memory';
  if (/^(files|dox|spaces|space:)/i.test(name)) return 'workspace';
  return 'messages'; // attachments, module context, unknown → "& other"
}

export function buildContextInfo(
  id: string,
  model: string,
  prompt: PromptSnapshot | null,
  records: TrailRecordLite[],
  history: ChatMsgLite[],
  usage?: ContextUsage | null,
): ContextInfo | null {
  if (!id || !prompt || !Array.isArray(prompt.sections)) return null;
  const sections = prompt.sections;
  const histSec = sections.find((s) => /^Conversation history/i.test(s.name));
  const histMatch = histSec ? /\((\d+)\s+messages/.exec(histSec.name) : null;
  const snapCount = histMatch ? Number(histMatch[1]) : NaN;

  // The trail's first call of the snapshot's turn: the real prompt size
  // the provider charged for the first model call of that turn.
  let firstPrompt: number | null = null;
  const snapRec = records.find((r) => r.turnId === prompt.turnId && r.state === 'finished');
  if (snapRec) {
    const first = snapRec.steps.find((s) => s.kind === 'assistant-turn' && s.call);
    if (first?.call && typeof first.call.promptTokens === 'number') firstPrompt = first.call.promptTokens;
  }

  const tokens = new Map<string, number>();
  let otherTotal = 0;
  for (const s of sections) {
    if (s === histSec) continue;
    otherTotal += s.tokens;
    const k = sectionKey(s.name);
    tokens.set(k, (tokens.get(k) ?? 0) + s.tokens);
  }
  tokens.set('messages', (tokens.get('messages') ?? 0) + estimateHistoryTokens(history));

  let tools: number | null = null;
  if (firstPrompt !== null) {
    const histSnap = Number.isFinite(snapCount)
      ? estimateHistoryTokens(history.slice(0, Math.min(snapCount, history.length)))
      : null;
    const base = histSnap !== null ? otherTotal + histSnap : prompt.totalTokens;
    tools = Math.max(0, firstPrompt - base);
  }

  const cats: ContextCategory[] = CATS.map((c) => ({
    ...c,
    tokens: c.key === 'tools' ? tools : (tokens.get(c.key) ?? 0),
  }));
  const used = cats.reduce((n, c) => n + (c.tokens ?? 0), 0);
  // The configured window from the backend wins (the DeepSeek-class
  // default of 128k understated a 512k window — 2026-12-27).
  const win = typeof usage?.contextWindow === 'number' && usage.contextWindow >= 1000
    ? Math.round(usage.contextWindow)
    : contextWindowFor(model);
  const denom = Math.max(win, used, 1);
  const pct = Math.round((used / denom) * 100);

  // Latest run: the last usage-bearing assistant call of the session's
  // most recent finished turn.
  let latest: ContextLatest | null = null;
  for (let i = records.length - 1; i >= 0 && !latest; i--) {
    const r = records[i];
    if (r.sessionId !== id || r.state !== 'finished') continue;
    for (let j = r.steps.length - 1; j >= 0; j--) {
      const st = r.steps[j];
      if (st.kind !== 'assistant-turn' || !st.call) continue;
      const c = st.call;
      if (typeof c.promptTokens === 'number' || typeof c.completionTokens === 'number') {
        latest = {
          inTok: typeof c.promptTokens === 'number' ? c.promptTokens : null,
          outTok: typeof c.completionTokens === 'number' ? c.completionTokens : null,
          cachedTok: typeof c.cachedTokens === 'number' ? c.cachedTokens : null,
        };
        break;
      }
    }
  }

  // Cache % and call time ride on the latest run (2026-12-27): the usage
  // API reports the last call's real facts, so the card can state them
  // instead of the footer guessing.
  const lc = usage?.lastCall ?? null;
  const num = (v: unknown): number | null => (typeof v === 'number' ? v : null);
  const inTok = latest?.inTok ?? num(lc?.promptTokens);
  const outTok = latest?.outTok ?? num(lc?.completionTokens);
  const cachedTok = latest?.cachedTok ?? num(lc?.cachedTokens);
  if (inTok !== null || outTok !== null) {
    const cachePct = inTok !== null && inTok > 0 && cachedTok !== null ? Math.round((cachedTok / inTok) * 100) : null;
    const ttft = num(lc?.ttftMs);
    const genMs = num(lc?.generationMs);
    const callMs = ttft !== null || genMs !== null ? (ttft ?? 0) + (genMs ?? 0) : null;
    latest = { inTok, outTok, cachedTok, cachePct, callMs };
  }

  return { used, window: win, pct, cats, latest };
}

/* ---------------- the DOM: chip + detail panel ---------------- */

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

export interface ContextDisplay {
  wrap: HTMLElement;
  chip: HTMLButtonElement;
  panel: HTMLElement;
  setOpen(open: boolean): void;
}

function paintSegments(host: HTMLElement, info: ContextInfo): void {
  host.replaceChildren();
  const denom = Math.max(info.window, info.used, 1);
  for (const c of info.cats) {
    const n = c.tokens ?? 0;
    if (n <= 0) continue;
    const seg = document.createElement('i');
    seg.className = 'agent-ctx-seg';
    seg.style.width = `${(n / denom) * 100}%`;
    seg.style.background = c.color;
    host.appendChild(seg);
  }
}

export function buildContextDisplay(
  info: ContextInfo,
  open: boolean,
  opts: { onToggle: (open: boolean) => void; onView: () => void },
): ContextDisplay {
  const wrap = el('div', 'agent-ctx-wrap');

  const chip = el('button', 'agent-ctx-chip') as HTMLButtonElement;
  chip.type = 'button';
  chip.title = `Context window — ~${fmtTokens(info.used)} of ${fmtTokens(info.window)} (${info.pct}%). Click for details.`;
  chip.setAttribute('aria-label', `Context window: ${fmtTokens(info.used)} of ${fmtTokens(info.window)}, ${info.pct}%. Click for details.`);
  chip.setAttribute('aria-expanded', String(open));
  const mini = el('span', 'agent-ctx-mini');
  paintSegments(mini, info);
  chip.append(mini, el('span', 'agent-ctx-pct', `${info.pct}%`));

  const panel = el('div', 'agent-ctx-panel');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'Context window details');

  const head = el('div', 'agent-ctx-head');
  head.append(
    el('span', 'agent-ctx-title', 'Context window'),
    el('span', 'agent-ctx-total', `${fmtTokens(info.used)} / ${fmtTokens(info.window)} · ${info.pct}%`),
  );
  const bar = el('div', 'agent-ctx-bar');
  paintSegments(bar, info);

  const legend = el('div', 'agent-ctx-legend');
  for (const c of info.cats) {
    // Hide empty categories; keep Tool schemas even when unknown ("—").
    if (c.tokens === 0 && c.key !== 'tools') continue;
    const row = el('div', 'agent-ctx-row');
    const sw = el('span', 'agent-ctx-swatch');
    sw.style.background = c.color;
    row.append(
      sw,
      el('span', 'agent-ctx-label', c.label),
      el('span', 'agent-ctx-val', c.tokens === null ? '—' : `~${fmtTokens(c.tokens)}`),
    );
    legend.appendChild(row);
  }

  const view = el('button', 'agent-ctx-view') as HTMLButtonElement;
  view.type = 'button';
  view.append(el('span', '', 'View context'), icon('chevron_right'));
  view.addEventListener('click', () => opts.onView());

  const divider = el('div', 'agent-ctx-divider');
  const latest = el('div', 'agent-ctx-latest');
  latest.appendChild(el('span', 'agent-ctx-latest-label', 'Latest run'));
  const facts = el('span', 'agent-ctx-latest-facts');
  if (info.latest && (info.latest.inTok !== null || info.latest.outTok !== null)) {
    const add = (label: string, val: number | null): void => {
      if (val === null) return;
      if (facts.childNodes.length) facts.appendChild(document.createTextNode(' · '));
      facts.appendChild(document.createTextNode(`${label} `));
      facts.appendChild(el('strong', '', fmtTokens(val)));
    };
    add('In', info.latest.inTok);
    add('Out', info.latest.outTok);
    add('Cached', info.latest.cachedTok);
    if (typeof info.latest.cachePct === 'number') {
      if (facts.childNodes.length) facts.appendChild(document.createTextNode(' · '));
      facts.appendChild(document.createTextNode('cache '));
      facts.appendChild(el('strong', '', `${info.latest.cachePct}%`));
    }
    if (typeof info.latest.callMs === 'number') {
      if (facts.childNodes.length) facts.appendChild(document.createTextNode(' · '));
      facts.appendChild(el('strong', '', `${(info.latest.callMs / 1000).toFixed(1)} s`));
    }
  } else {
    facts.textContent = '—';
  }
  latest.appendChild(facts);

  panel.append(head, bar, legend, view, divider, latest);
  panel.classList.toggle('hidden', !open);

  const setOpen = (v: boolean): void => {
    chip.setAttribute('aria-expanded', String(v));
    panel.classList.toggle('hidden', !v);
  };
  chip.addEventListener('click', () => {
    const next = chip.getAttribute('aria-expanded') !== 'true';
    setOpen(next);
    opts.onToggle(next);
  });

  wrap.append(chip, panel);
  return { wrap, chip, panel, setOpen };
}

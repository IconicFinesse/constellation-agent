// Tool registry. Every tool is a manifest: name, description, JSON-schema
// parameters, risk class, and its OWN timeout. Risk class drives the consent
// gate: 'gated' tools hold for the admin's decision before they run.
// Write tools are confined to L1 — paths resolve against the L1 root
// and escapes are rejected. Read tools speak the layered vocabulary
// (0.81.0): L0/… reads the shipped system layer through the same
// layered door the file manager uses; no tool can write L0.
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { readLayout, writeLayout, currentTileRegistry, starterLayout, type TilePlacement } from './dashboard';
import { scaffoldModule } from './scaffold';
import { readFileText, readFileTextLines, listFiles, readBinaryLayered, L0_READONLY_ERROR, isPrivateReserved } from './files';
import type { SystemLayer } from './system-layer';
import { imageMimeForPath, MAX_IMAGE_BYTES } from './vision';
import { issueToken } from './auth';
import { loadSession } from './sessions';

export interface ToolContext {
  dataDir: string;
  system?: SystemLayer;
  /** The active session (0.102.0): per-thread history reads are scoped to
   *  this id and never accept a caller-supplied session parameter. */
  sessionId?: string;
  runnerUrl?: string;
  /** Vision (0.83.0): whether the configured model accepts images —
   *  view_image refuses honestly when it is off. */
  vision?: boolean;
  /** Abort semantics (0.92.0): the turn's abort signal. dispatchTool
   *  races execute/timeout/abort — a Stop ends a slow tool at once. */
  signal?: AbortSignal;
}

export interface ToolResult {
  text: string;
  sandboxTaskId?: string;
  sandboxExitCode?: number;
  /** Vision (0.83.0): an image to show the model with this result
   *  (view_image). A reference — dispatch passes it to the engine,
   *  which marks the tool message; materialization reads the bytes. */
  image?: { path: string; mime: string };
}

export interface ToolManifest {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  risk: 'safe' | 'gated';
  timeoutMs: number;
  /** Parallel dispatch (0.87.0): this tool carries no side effects a
   *  sibling call could observe, so the engine may run it alongside the
   *  other `parallel` tools of the same model batch. Only read-only
   *  tools set this — writers (file_write is `safe` too) and every gated
   *  tool stay serial. */
  parallel?: boolean;
  execute: (args: Record<string, unknown>, ctx: ToolContext) => Promise<string | ToolResult>;
}

/** Resolve a tool-supplied path inside L1, or throw. The agent's world is
 *  L1; anything that resolves outside it does not exist as far as tools know. */
export function resolveInL1(dataDir: string, p: unknown): string {
  if (typeof p !== 'string' || p.length === 0) throw new Error('path required');
  const root = path.resolve(dataDir);
  const full = path.resolve(root, p.replace(/^\/+/, ''));
  if (full !== root && !full.startsWith(root + path.sep)) throw new Error(`path escapes the workspace: ${p}`);
  return full;
}

/** Parse a tool write path: null means L0 (refuse); layer is L1 for
 *  validated product changesets or L2 for ordinary private writes. */
function writablePath(p: unknown): { layer: 'L1' | 'L2'; rel: string } | null {
  if (typeof p !== 'string') return null;
  const clean = p.replace(/\\/g, '/').replace(/^\/+/, '');
  if (clean === 'L0' || clean.startsWith('L0/')) return null;
  if (clean === 'L1') return { layer: 'L1', rel: '' };
  if (clean.startsWith('L1/')) return { layer: 'L1', rel: clean.slice(3) };
  const inner = clean === 'L2' ? '' : clean.startsWith('L2/') ? clean.slice(3) : clean;
  if (isPrivateReserved(inner)) return null;
  return { layer: 'L2', rel: inner };
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Cap a text payload, and SAY so when it happens. A silent cut looks like
 *  success with missing data (CA's capability report, 2026-12-16); a marked
 *  cut is an honest envelope the agent can reason about. */
export function capText(s: string, max: number): string {
  return s.length > max ? s.slice(0, max) + '\n[truncated]' : s;
}

export const TOOLS: ToolManifest[] = [
  {
    name: 'file_read',
    description: 'Read a text file. Paths are layered: L2/… or a bare path reads private state; L1/… reads editable product source (modules/_core, authoring, starter, root/AGENTS.md); L0/… reads the read-only image factory seed. Binary files report as binary instead of dumping bytes. Optional offset/limit read the file in line slices: offset is a 1-based line number, limit a line count (the reply then notes which lines of how many you got) — use it for files too big for one read, e.g. a spilled tool result under L2/workspaces/spill/.',
    parameters: { type: 'object', properties: { path: { type: 'string' }, offset: { type: 'number' }, limit: { type: 'number' } }, required: ['path'] },
    risk: 'safe',
    parallel: true,
    timeoutMs: 10_000,
    execute: async (args, ctx) => {
      const rel = str(args.path);
      const wantSlice = typeof args.offset === 'number' || typeof args.limit === 'number';
      if (wantSlice) {
        const offset = typeof args.offset === 'number' && Number.isFinite(args.offset) ? Math.max(1, Math.floor(args.offset)) : 1;
        const limit = typeof args.limit === 'number' && Number.isFinite(args.limit) && args.limit > 0 ? Math.floor(args.limit) : null;
        const slice = readFileTextLines(ctx.dataDir, rel, offset, limit);
        if (!slice) return `file_read: not found (or not a readable file): ${rel}`;
        if ('binary' in slice) return `file_read: ${rel} is a binary file — its bytes are not text.`;
        const body = slice.truncated ? `${slice.content}\n[truncated]` : slice.content;
        return `${body}\n[lines ${slice.startLine}–${slice.endLine} of ${slice.totalLines}]`;
      }
      const out = readFileText(ctx.dataDir, rel);
      if (!out) return `file_read: not found (or not a readable file): ${rel}`;
      if ('binary' in out) return `file_read: ${rel} is a binary file — its bytes are not text.`;
      return out.truncated ? `${out.content}\n[truncated]` : out.content;
    },
  },
  {
    name: 'view_image',
    description: 'Look at an image yourself: <path> in the layered vocabulary (L0/… or L1/…), PNG, JPEG, or WebP up to 5 MB. The image is placed in front of the model together with this result — you actually see it, so you can judge a chart, a screenshot, or a photo and act on what it shows. Works only when the configured model supports images (the vision toggle in Settings); with a text-only model it returns a refusal instead of pretending.',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    risk: 'safe',
    parallel: true,
    timeoutMs: 15_000,
    execute: async (args, ctx) => {
      const p = str(args.path);
      if (!ctx.vision) return 'view_image: the current model is text-only (vision is off), so the image was not shown. If the user wants you to see images, they can enable vision in Settings with a vision-capable model.';
      const mime = imageMimeForPath(p);
      if (!mime) return `view_image: ${p} is not a PNG, JPEG, or WebP image.`;
      const buf = readBinaryLayered(ctx.dataDir, p, MAX_IMAGE_BYTES);
      if (!buf) return `view_image: ${p} not found (or over the 5 MB image limit).`;
      return { text: `view_image: ${p} (${mime}, ${buf.length} bytes) — the image itself accompanies this result.`, image: { path: p, mime } } as ToolResult;
    },
  },
  {
    name: 'screenshot',
    description: 'See your own WebUI the way the user does: capture a screenshot of a window route (a hash route like #/ for the dashboard, or #/m/_core/spaces) at a desktop viewport. The PNG is saved under screenshots/ in L1 and, with vision on, shown to you with this result — use it to check how a module, space, or the dashboard actually renders before calling it done. Viewing only; it cannot click or type.',
    parameters: { type: 'object', properties: { route: { type: 'string' }, width: { type: 'number' }, height: { type: 'number' } }, required: [] },
    risk: 'safe',
    parallel: true,
    timeoutMs: 180_000,
    execute: async (args, ctx) => {
      if (!ctx.runnerUrl) return 'screenshot unavailable: no runner is configured.';
      const route = typeof args.route === 'string' && args.route.trim() ? args.route.trim() : '#/';
      if (!route.startsWith('#/') || /[\s\\]/.test(route) || route.includes('..')) {
        return `screenshot: "${route}" is not a window route — pass a hash route like #/ or #/m/_core/spaces.`;
      }
      const width = typeof args.width === 'number' && Number.isFinite(args.width) ? Math.min(2560, Math.max(320, Math.round(args.width))) : 1440;
      const height = typeof args.height === 'number' && Number.isFinite(args.height) ? Math.min(1600, Math.max(240, Math.round(args.height))) : 900;
      // The capture container gets a five-minute token, minted here
      // and never stored; it dies with the capture either way.
      const token = issueToken(ctx.dataDir, 5 * 60_000);
      if (!token) return 'screenshot: this habitat has no sign-in configured, so no capture session can be minted.';
      const payload = JSON.stringify({ url: `http://ca2:3220/${route}`, token, width, height });
      const call = () => fetch(`${ctx.runnerUrl}/screenshot`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload });
      let res = await call();
      let errBody = res.ok ? null : (await res.json().catch(() => null)) as { message?: string; retryable?: boolean } | null;
      if (!res.ok && errBody?.retryable) {
        await new Promise((r) => setTimeout(r, 500));
        res = await call();
        errBody = res.ok ? null : (await res.json().catch(() => null)) as { message?: string; retryable?: boolean } | null;
      }
      if (!res.ok) return `screenshot failed: ${errBody?.message ?? `runner returned HTTP ${res.status}`}`;
      const data = (await res.json()) as { pngBase64?: string; composed?: boolean; title?: string };
      if (!data.pngBase64) return 'screenshot failed: the runner returned no image.';
      const buf = Buffer.from(data.pngBase64, 'base64');
      const slug = route.replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'home';
      const name = `${new Date().toISOString().replace(/[:.]/g, '-')}-${slug}.png`;
      const rel = `screenshots/${name}`;
      const dest = path.join(ctx.dataDir, 'screenshots', name);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, buf);
      if (!fs.existsSync(dest)) return 'screenshot failed: the capture could not be saved.';
      const composedNote = data.composed === false
        ? ' WARNING: the window did not compose in the capture — this likely shows the sign-in screen, so the capture session did not take; do not judge the UI from it.'
        : '';
      const visionNote = ctx.vision ? ' The image itself accompanies this result.' : ' Vision is off in Settings, so you cannot see it in this turn; the file is saved for the user.';
      return { text: `screenshot: ${route} at ${width}×${height} saved to ${rel} (${buf.length} bytes).${composedNote}${visionNote}`, image: { path: rel, mime: 'image/png' } } as ToolResult;
    },
  },
  {
    name: 'thread_search',
    description: 'Search this entire session’s stored history — including messages hidden behind the compaction overlay or an elision stub — for a literal, case-insensitive phrase. Returns bounded snippets with stable message indexes and whether each is compacted or hot. Search a tool call ID to locate both its call and result, then use thread_read for the exact original message.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Literal phrase to find (case-insensitive); a tool call ID is a useful query.' },
        role: { type: 'string', enum: ['user', 'assistant', 'tool', 'system'], description: 'Optional exact role filter.' },
        limit: { type: 'number', description: 'Maximum matches to return (default 10, clamp 1–50).' },
      },
      required: ['query'],
    },
    risk: 'safe',
    parallel: true,
    timeoutMs: 10_000,
    execute: async (args, ctx) => {
      if (!ctx.sessionId) return 'thread_search: unavailable — no active session context.';
      const query = str(args.query).trim();
      if (!query) return 'thread_search: query is required.';
      const role = args.role === undefined ? undefined : str(args.role);
      if (role !== undefined && !['user', 'assistant', 'tool', 'system'].includes(role)) return 'thread_search: role must be user, assistant, tool or system.';
      const rawLimit = typeof args.limit === 'number' && Number.isFinite(args.limit) ? Math.floor(args.limit) : 10;
      const limit = Math.min(50, Math.max(1, rawLimit));
      const session = loadSession(ctx.dataDir, ctx.sessionId);
      const mirror = session.compactions?.length ? session.compactions[session.compactions.length - 1].coversUntil : 0;
      const needle = query.toLowerCase();
      const all: { index: number; message: string; role: string; status: 'compacted' | 'hot'; snippet: string }[] = [];
      for (let index = 0; index < session.history.length; index++) {
        const m = session.history[index];
        if (role && m.role !== role) continue;
        const haystack = [m.role, m.content, m.tool_calls?.length ? JSON.stringify(m.tool_calls) : '', m.tool_call_id ?? ''].filter(Boolean).join('\n');
        const at = haystack.toLowerCase().indexOf(needle);
        if (at < 0) continue;
        const from = Math.max(0, at - 500);
        const to = Math.min(haystack.length, at + query.length + 500);
        const snippet = `${from > 0 ? '…' : ''}${haystack.slice(from, to)}${to < haystack.length ? '…' : ''}`;
        all.push({ index, message: `m:${index}`, role: m.role, status: index < mirror ? 'compacted' : 'hot', snippet });
      }
      return JSON.stringify({ query, total: all.length, returned: Math.min(limit, all.length), limit, truncated: all.length > limit, matches: all.slice(0, limit) });
    },
  },
  {
    name: 'thread_read',
    description: 'Read exact stored messages from this session by inclusive history index — including full tool arguments and the original tool result behind a compaction stub. Read at most 20 messages per call. This never reads another session and never modifies history.',
    parameters: {
      type: 'object',
      properties: {
        start: { type: 'number', description: 'Inclusive zero-based history index.' },
        end: { type: 'number', description: 'Optional inclusive end index (default same as start; at most start + 19).' },
      },
      required: ['start'],
    },
    risk: 'safe',
    parallel: true,
    timeoutMs: 10_000,
    execute: async (args, ctx) => {
      if (!ctx.sessionId) return 'thread_read: unavailable — no active session context.';
      if (typeof args.start !== 'number' || !Number.isInteger(args.start)) return 'thread_read: start must be an integer history index.';
      const start = args.start;
      const end = args.end === undefined ? start : args.end;
      if (typeof end !== 'number' || !Number.isInteger(end)) return 'thread_read: end must be an integer history index.';
      if (start < 0 || end < start) return `thread_read: invalid range ${start}..${end}.`;
      if (end - start + 1 > 20) return `thread_read: range ${start}..${end} exceeds the 20-message read bound.`;
      const session = loadSession(ctx.dataDir, ctx.sessionId);
      if (start >= session.history.length) return `thread_read: start ${start} is outside the stored history (${session.history.length} messages).`;
      if (end >= session.history.length) return `thread_read: end ${end} is outside the stored history (${session.history.length} messages).`;
      const mirror = session.compactions?.length ? session.compactions[session.compactions.length - 1].coversUntil : 0;
      const messages = [];
      for (let index = start; index <= end; index++) {
        messages.push({ index, messageId: `m:${index}`, status: index < mirror ? 'compacted' : 'hot', message: session.history[index] });
      }
      return JSON.stringify({ start, end, returned: messages.length, messages });
    },
  },
  {
    name: 'file_list',
    description: 'List a folder\u2019s entries: names, whether each is a file or folder, and file sizes. Three layers: L0 is the read-only factory seed, L1 is editable product source, L2 is private state. With no path, lists the virtual root (L0, L1, L2); L0/\u2026, L1/\u2026 and L2/\u2026 list inside each layer; a bare path resolves inside private L2. Use it to see what exists instead of guessing paths.',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: [] },
    risk: 'safe',
    parallel: true,
    timeoutMs: 10_000,
    execute: async (args, ctx) => {
      const rel = typeof args.path === 'string' ? args.path : '';
      const listing = listFiles(ctx.dataDir, rel);
      if (!listing) return `file_list: not found (or not a folder): ${rel || '/'}`;
      const entries = [...listing.entries].sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
      const MAX = 500;
      const lines = entries.slice(0, MAX).map((e) => (e.dir ? `${e.name}/` : e.size >= 0 ? `${e.name} (${e.size} bytes)` : e.name));
      if (entries.length > MAX) lines.push(`[truncated: ${entries.length - MAX} more entries]`);
      return lines.length ? lines.join('\n') : '(empty folder)';
    },
  },
  {
    name: 'file_write',
    description: 'Write a text file. L2/ or bare paths write private user state directly; L1/ product paths (modules/_core, authoring, starter, root/AGENTS.md) go through the validated system changeset with one file. Use system_edit for a multi-file product change. L0/ paths are refused — the factory seed is read-only.',
    parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] },
    risk: 'safe',
    timeoutMs: 60_000,
    execute: async (args, ctx) => {
      const wp = writablePath(args.path);
      if (wp === null) return `file_write: ${L0_READONLY_ERROR}.`;
      if (wp.layer === 'L1') {
        if (!ctx.system) return 'file_write: the editable system layer is unavailable';
        try {
          const out = await ctx.system.editChangeset([{ path: wp.rel, content: str(args.content) }], `system: edit ${wp.rel}`);
          return `wrote ${args.path} (${str(args.content).length} chars) as product commit ${out.commit}`;
        } catch (err) { return `file_write refused: ${err instanceof Error ? err.message : 'validation failed'}`; }
      }
      const full = resolveInL1(ctx.dataDir, wp.rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, str(args.content));
      return `wrote ${args.path} (${str(args.content).length} chars)`;
    },
  },
  {
    name: 'file_delete',
    description: 'Delete a file from L2 private state, or a product file through a validated L1 system changeset. L0/ paths are refused. This is gated: it holds for approval before running.',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    risk: 'gated',
    timeoutMs: 60_000,
    execute: async (args, ctx) => {
      const wp = writablePath(args.path);
      if (wp === null) return `file_delete: ${L0_READONLY_ERROR}.`;
      if (wp.layer === 'L1') {
        if (!ctx.system) return 'file_delete: the editable system layer is unavailable';
        try {
          const out = await ctx.system.editChangeset([{ path: wp.rel, content: null }], `system: delete ${wp.rel}`);
          return `deleted ${args.path} as product commit ${out.commit}`;
        } catch (err) { return `file_delete refused: ${err instanceof Error ? err.message : 'validation failed'}`; }
      }
      const full = resolveInL1(ctx.dataDir, wp.rel);
      fs.unlinkSync(full);
      return `deleted ${args.path}`;
    },
  },
  {
    name: 'system_status',
    description: 'Read the editable system layer state: habitat/product/live commits, pending release, local product commits, changed paths, and validation errors. Read-only; no private file contents.',
    parameters: { type: 'object', properties: {} },
    risk: 'safe',
    parallel: true,
    timeoutMs: 10_000,
    execute: async (_args, ctx) => {
      if (!ctx.system) return 'system_status: the editable system layer is unavailable';
      return JSON.stringify(await ctx.system.status(), null, 2);
    },
  },
  {
    name: 'system_edit',
    description: 'Make a validated multi-file change to editable product source (L1): paths under modules/_core, authoring, starter, or root/AGENTS.md. All operations commit together after the candidate compiles and loads; invalid changes never become live. content null deletes. GATED: changing the product is a system change.',
    parameters: {
      type: 'object',
      properties: {
        changes: { type: 'array', items: { type: 'object', properties: { path: { type: 'string' }, content: { type: ['string', 'null'] } }, required: ['path', 'content'] } },
        message: { type: 'string' },
      },
      required: ['changes', 'message'],
    },
    risk: 'gated',
    timeoutMs: 180_000,
    execute: async (args, ctx) => {
      if (!ctx.system) return 'system_edit: the editable system layer is unavailable';
      const changes = Array.isArray(args.changes) ? args.changes as { path: string; content: string | null }[] : [];
      try {
        const out = await ctx.system.editChangeset(changes, str(args.message) || 'system: product change');
        return `committed product change ${out.commit} (${out.files.length} file${out.files.length === 1 ? '' : 's'}): ${out.files.join(', ')}`;
      } catch (err) { return `system_edit refused: ${err instanceof Error ? err.message : 'validation failed'}`; }
    },
  },
  {
    name: 'system_reset',
    description: 'Restore one shipped module under modules/_core/<name> to the last accepted factory release. Creates a new recoverable product commit; earlier work stays in product history. GATED.',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    risk: 'gated',
    timeoutMs: 180_000,
    execute: async (args, ctx) => {
      if (!ctx.system) return 'system_reset: the editable system layer is unavailable';
      try {
        const out = await ctx.system.resetModule(args.path);
        return `reset ${out.path} to seeded as product commit ${out.commit}`;
      } catch (err) { return `system_reset refused: ${err instanceof Error ? err.message : 'validation failed'}`; }
    },
  },
  {
    name: 'sleep',
    description: 'Wait for the given number of milliseconds (useful for pacing and for long-running work demonstrations).',
    parameters: { type: 'object', properties: { ms: { type: 'number' } }, required: ['ms'] },
    risk: 'safe',
    timeoutMs: 300_000,
    execute: async (args) => {
      const ms = typeof args.ms === 'number' ? args.ms : 0;
      await new Promise((r) => setTimeout(r, ms));
      return `slept ${ms}ms`;
    },
  },
  {
    name: 'web_read',
    description: 'Fetch a public web page and return its readable text and title. Public addresses only: private, LAN, tailnet, and reserved ranges are refused by the fetcher, and every redirect hop is re-validated. Use for reading articles, docs, and pages the user points at.',
    parameters: {
      type: 'object',
      properties: { url: { type: 'string' } },
      required: ['url'],
    },
    risk: 'safe',
    parallel: true,
    timeoutMs: 30_000,
    execute: async (args, ctx) => {
      if (!ctx.runnerUrl) return 'web_read unavailable: no runner is configured.';
      const res = await fetch(`${ctx.runnerUrl}/web/read`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: str(args.url) }),
      });
      const data = (await res.json()) as { ok: boolean; error?: string; url?: string; title?: string; text?: string; status?: number };
      if (!res.ok || !data.ok) return `web_read failed: ${data.error ?? `runner returned HTTP ${res.status}`}`;
      return `${data.title ? `${data.title}\n` : ''}${data.url ?? ''}\n\n${capText(data.text ?? '', 20000)}`;
    },
  },
  {
    name: 'run_code',
    description: 'Run code in a disposable sandbox container (no network, no keys, no admin files). Languages: "node" or "python". Optionally pass input files and declare output filenames to bring back into the workspace.',
    parameters: {
      type: 'object',
      properties: {
        language: { type: 'string', enum: ['node', 'python'] },
        code: { type: 'string' },
        files: { type: 'object', additionalProperties: { type: 'string' } },
        outputs: { type: 'array', items: { type: 'string' } },
      },
      required: ['code'],
    },
    risk: 'safe',
    timeoutMs: 120_000,
    execute: async (args, ctx) => {
      if (!ctx.runnerUrl) return 'run_code unavailable: no sandbox runner is configured.';
      const taskId = `sbx-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
      const language = args.language === 'python' ? 'python' : 'node';
      const files = (args.files && typeof args.files === 'object' ? args.files : {}) as Record<string, string>;
      const outputs = Array.isArray(args.outputs) ? (args.outputs as string[]) : [];
      const payload = JSON.stringify({ taskId, language, code: str(args.code), files, outputs, timeoutMs: 120_000 });
      let res = await fetch(`${ctx.runnerUrl}/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
      });
      let errBody = res.ok ? null : (await res.json().catch(() => null)) as { message?: string; retryable?: boolean } | null;
      if (!res.ok && errBody?.retryable) {
        // One immediate retry on a transient runner failure (F-3):
        // the runner's error contract marks what is safe to retry,
        // and its message — not a bare status — is what surfaces.
        await new Promise((r) => setTimeout(r, 500));
        res = await fetch(`${ctx.runnerUrl}/run`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: payload,
        });
        errBody = res.ok ? null : (await res.json().catch(() => null)) as { message?: string; retryable?: boolean } | null;
      }
      if (!res.ok) return `run_code failed: ${errBody?.message ?? `sandbox runner returned HTTP ${res.status}`}`;
      const data = (await res.json()) as { exitCode: number | null; exitKnown?: boolean; stdout: string; stderr: string; outputs: Record<string, string>; outputResults?: { name: string; status: string }[]; timedOut?: boolean };
      // Declared outputs land in the workspace under the task's own folder —
      // the explicit hand-off: nothing else comes back from the sandbox.
      // The saved list is composed from what is verified on disk after
      // the writes, never from the runner's say-so alone, and the
      // folder line prints only when a folder was actually created
      // (F-4: an "outputs saved" claim must be true by construction).
      const outDir = path.join(ctx.dataDir, 'workspaces', taskId);
      const saved: string[] = [];
      for (const [name, content] of Object.entries(data.outputs ?? {})) {
        const dest = resolveInL1(ctx.dataDir, path.join('workspaces', taskId, name));
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, content);
        if (fs.existsSync(dest)) saved.push(name);
      }
      const skipped = (data.outputResults ?? []).filter((r) => r.status !== 'saved');
      const exitLine = data.exitKnown === false && !data.timedOut
        ? 'exit code: unknown (the runner could not read the exit record — flagged, not a script result)'
        : `exit code: ${data.exitCode}${data.timedOut ? ' (timed out and was stopped)' : ''}`;
      const parts = [
        exitLine,
        data.stdout ? `stdout:\n${capText(data.stdout, 4000)}` : '',
        data.stderr ? `stderr:\n${capText(data.stderr, 2000)}` : '',
        saved.length ? `outputs saved under workspaces/${taskId}/: ${saved.join(', ')}` : '',
        saved.length ? `(output folder: ${outDir})` : '',
        skipped.length ? `outputs skipped: ${skipped.map((r) => `${r.name} (${r.status})`).join(', ')}` : '',
        outputs.length && !saved.length ? 'no outputs were saved.' : '',
      ].filter(Boolean);
      return { text: parts.join('\n'), sandboxTaskId: taskId, sandboxExitCode: typeof data.exitCode === 'number' ? data.exitCode : -1 } as ToolResult;
    },
  },
  // ---- The Dashboard tools (Makeover Step 6) -------------------------
  // The homepage is not a disposable space: reads are safe, every
  // mutation is GATED, and there is no delete-dashboard verb. Writes
  // validate against the live tile registry (unknown types and
  // undeclared spans are refused) and version like every layout write.
  {
    name: 'module_scaffold',
    description: 'Create a NEW user module in private L2 from the authoring kit\u2019s module template: modules/brauk/<name>/ with a working view, store, server half, and a starter tool, manifest pre-validated, versioned as a private commit, and loaded live. To change a shipped module, edit L1/_core in place with system_edit instead. Use this as the first step when building a new module — never hand-copy the template. Refuses if the name is invalid or the module already exists. GATED: creating a module changes the user\u2019s system.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Module name: lowercase letters, digits, hyphens (e.g. "reading-list"). Becomes the folder name and the <name>_ping starter tool.' },
        title: { type: 'string', description: 'Display title (optional; defaults to the name in Title Case).' },
      },
      required: ['name'],
    },
    risk: 'gated',
    timeoutMs: 30_000,
    execute: async (args, ctx) => scaffoldModule(ctx.dataDir, args),
  },
  {
    name: 'dashboard_get',
    description: 'Read the homepage (dashboard) layout and the registry of tile types that modules offer. The dashboard is the user\'s homepage — built over time, changed deliberately.',
    parameters: { type: 'object', properties: {} },
    risk: 'safe',
    timeoutMs: 10_000,
    execute: async (_args, ctx) => {
      const layout = readLayout(ctx.dataDir);
      const registry = [...currentTileRegistry().entries()].map(([type, d]) => ({ type, title: d.title, spans: d.spans }));
      return JSON.stringify({ layout, registry }, null, 2);
    },
  },
  {
    name: 'dashboard_add_tile',
    description: 'Add a tile to the homepage layout (optionally before an existing instance; otherwise appended). The type must be a registered tile type from dashboard_get\'s registry, the span one of its declared spans. One placement per type. GATED: the user approves homepage changes.',
    parameters: {
      type: 'object',
      properties: {
        type: { type: 'string', description: 'Tile type, e.g. "_core/skills:skills"' },
        span: { type: 'number', description: 'Grid columns (1, 2 or 4); must be declared for the type. Defaults to its smallest declared span.' },
        before: { type: 'string', description: 'Instance id to insert before (optional)' },
      },
      required: ['type'],
    },
    risk: 'gated',
    timeoutMs: 10_000,
    execute: async (args, ctx) => {
      const type = str(args.type);
      const decl = currentTileRegistry().get(type);
      if (!decl) throw new Error(`tile type not registered: "${type}" (see dashboard_get for the registry)`);
      const layout = readLayout(ctx.dataDir);
      if (layout.tiles.some((t) => t.type === type)) throw new Error(`tile type already placed: "${type}" (one placement per type)`);
      const span = typeof args.span === 'number' ? args.span : decl.spans[0];
      const tileId = type.split(':')[1] ?? 'tile';
      let instance = tileId;
      for (let n = 2; layout.tiles.some((t) => t.instance === instance); n++) instance = `${tileId}-${n}`;
      const placement: TilePlacement = { instance, type, span };
      const before = str(args.before);
      const at = before ? layout.tiles.findIndex((t) => t.instance === before) : -1;
      if (at >= 0) layout.tiles.splice(at, 0, placement); else layout.tiles.push(placement);
      writeLayout(ctx.dataDir, layout, currentTileRegistry());
      return `added tile ${instance} (${type}, span ${span})${at >= 0 ? ` before ${before}` : ''}. The homepage now has ${layout.tiles.length} tiles.`;
    },
  },
  {
    name: 'dashboard_remove_tile',
    description: 'Remove one tile placement from the homepage layout by instance id. The tile type stays registered; the user can re-add it. GATED.',
    parameters: { type: 'object', properties: { instance: { type: 'string' } }, required: ['instance'] },
    risk: 'gated',
    timeoutMs: 10_000,
    execute: async (args, ctx) => {
      const layout = readLayout(ctx.dataDir);
      const at = layout.tiles.findIndex((t) => t.instance === str(args.instance));
      if (at < 0) throw new Error(`no tile placement with instance "${str(args.instance)}"`);
      const [removed] = layout.tiles.splice(at, 1);
      writeLayout(ctx.dataDir, layout, currentTileRegistry());
      return `removed tile ${removed.instance} (${removed.type}). The homepage now has ${layout.tiles.length} tiles.`;
    },
  },
  {
    name: 'dashboard_move_tile',
    description: 'Move a tile placement before another instance (or to the end when "before" is omitted). GATED.',
    parameters: {
      type: 'object',
      properties: { instance: { type: 'string' }, before: { type: 'string', description: 'Instance to move before; omit to move to the end' } },
      required: ['instance'],
    },
    risk: 'gated',
    timeoutMs: 10_000,
    execute: async (args, ctx) => {
      const layout = readLayout(ctx.dataDir);
      const from = layout.tiles.findIndex((t) => t.instance === str(args.instance));
      if (from < 0) throw new Error(`no tile placement with instance "${str(args.instance)}"`);
      const [moved] = layout.tiles.splice(from, 1);
      const before = str(args.before);
      const to = before ? layout.tiles.findIndex((t) => t.instance === before) : -1;
      if (to >= 0) layout.tiles.splice(to, 0, moved); else layout.tiles.push(moved);
      writeLayout(ctx.dataDir, layout, currentTileRegistry());
      return `moved tile ${moved.instance} to position ${to >= 0 ? to + 1 : layout.tiles.length} of ${layout.tiles.length}.`;
    },
  },
  {
    name: 'dashboard_set_span',
    description: 'Change a tile placement\'s span (grid columns: 1, 2 or 4 — must be one of the type\'s declared spans). GATED.',
    parameters: {
      type: 'object',
      properties: { instance: { type: 'string' }, span: { type: 'number' } },
      required: ['instance', 'span'],
    },
    risk: 'gated',
    timeoutMs: 10_000,
    execute: async (args, ctx) => {
      const layout = readLayout(ctx.dataDir);
      const tile = layout.tiles.find((t) => t.instance === str(args.instance));
      if (!tile) throw new Error(`no tile placement with instance "${str(args.instance)}"`);
      tile.span = typeof args.span === 'number' ? args.span : tile.span;
      writeLayout(ctx.dataDir, layout, currentTileRegistry());
      return `tile ${tile.instance} (${tile.type}) now spans ${tile.span}.`;
    },
  },
];

// Module-registered tools (Phase 2B): the module host installs its validated
// manifests here after each scan. Core tools always win a name collision —
// the host refuses colliding module tools before they ever reach this list.
let moduleTools: ToolManifest[] = [];

export function setModuleTools(tools: ToolManifest[]): void {
  moduleTools = tools;
}

export function allTools(): ToolManifest[] {
  return [...TOOLS, ...moduleTools];
}

export function toolByName(name: string): ToolManifest | undefined {
  return allTools().find((t) => t.name === name);
}

/** OpenAI-style tools payload for the provider layer. */
export function toolsPayload(): unknown[] {
  return allTools().map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }));
}

/** Digest of the manifest set — part of the prompt prefix, so the trail
 *  proves exactly which tool set a turn ran with. */
export function toolManifestDigest(): string {
  const canonical = allTools().map((t) => ({ name: t.name, description: t.description, parameters: t.parameters, risk: t.risk, timeoutMs: t.timeoutMs }));
  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex').slice(0, 16);
}

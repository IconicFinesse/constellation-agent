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
import { readLayout, writeLayout, currentTileRegistry, currentApplicationRegistry, type TilePlacement, type DesktopShortcut } from './dashboard';
import { SpacesStore, SPACE_ID_RE, validateSpaceSurface, type SpaceSurface } from './spaces';
import { getActiveHost, type ModuleInfo } from './modules';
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
  /** OS shell intent channel (Item 5): open/run-command requests are
   *  delivered to a connected window in memory; never a private-state write. */
  shellIntent?: (intent: ShellIntent) => void;
}

export type ShellIntent =
  | { kind: 'open-app'; app: string; mode: 'focused' | 'beside' }
  | { kind: 'run-command'; commandId: string };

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

function shellAppsFrom(modules: ModuleInfo[]) {
  return modules
    .filter((m) => m.status === 'loaded' && m.shell?.application)
    .map((m) => ({
      id: m.id, title: m.title, description: m.description, icon: m.icon,
      route: `#/m/${encodeURIComponent(m.author)}/${encodeURIComponent(m.name)}`,
      launcher: m.shell.launcher,
    }))
    .sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }) || a.id.localeCompare(b.id));
}

function shellCommandsFrom(modules: ModuleInfo[]) {
  const out: {
    id: string; localId: string; ownerId: string; ownerTitle: string; title: string; description: string;
    icon: string; category: string; order: number; shortcut: string; keywords: string[]; visible: boolean; enabled: boolean;
    action: { kind: 'route' | 'system' | 'event'; route?: string; system?: string; event?: string };
  }[] = [];
  for (const m of modules) {
    if (m.status !== 'loaded' || !m.shell) continue;
    for (const cmd of m.shell.commands ?? []) {
      out.push({ ...cmd, id: `${m.id}:${cmd.id}`, localId: cmd.id, ownerId: m.id, ownerTitle: m.title });
    }
  }
  return out.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }) || a.id.localeCompare(b.id));
}

function shellContextProvidersFrom(modules: ModuleInfo[]) {
  const out: {
    id: string; contextId: string; ownerId: string; ownerTitle: string; title: string; description: string;
    actions: { id: string; title: string }[];
    provenance: { ownerId: string; ownerTitle: string; contextId: string; providerTitle: string };
  }[] = [];
  for (const m of modules) {
    if (m.status !== 'loaded' || !m.shell) continue;
    const byLocal = new Map((m.shell.commands ?? []).map((c) => [c.id, c]));
    for (const ctx of m.shell.context ?? []) {
      out.push({
        id: `${m.id}:${ctx.id}`, contextId: ctx.id, ownerId: m.id, ownerTitle: m.title,
        title: ctx.title, description: ctx.description,
        actions: ctx.commands.map((ref) => byLocal.get(ref)).filter((c): c is NonNullable<typeof c> => !!c)
          .map((c) => ({ id: `${m.id}:${c.id}`, title: c.title })),
        provenance: { ownerId: m.id, ownerTitle: m.title, contextId: ctx.id, providerTitle: ctx.title },
      });
    }
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

/** Cap a text payload, and SAY so when it happens. A silent cut looks like
 *  success with missing data (CA's capability report, 2026-12-16); a marked
 *  cut is an honest envelope the agent can reason about. */
export function capText(s: string, max: number): string {
  return s.length > max ? s.slice(0, max) + '\n[truncated]' : s;
}

export const TOOLS: ToolManifest[] = [
  {
    name: 'file_read',
    description: 'Read a text file. Paths are layered: L2/… or a bare path reads private state; L1/… reads editable product source (modules/_core, authoring, starter, root/AGENTS.md); L0/… reads the read-only CA runtime. Binary files report as binary instead of dumping bytes. Optional offset/limit read the file in line slices: offset is a 1-based line number, limit a line count (the reply then notes which lines of how many you got) — use it for files too big for one read, e.g. a spilled tool result under L2/workspaces/spill/.',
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
    description: 'Look at an image yourself: <path> in the layered vocabulary (L0/… or L1/…), PNG, JPEG, or WebP up to 5 MB. The image is placed in front of the model together with this result — you actually see it, so you can judge a chart, a screenshot, or a photo and act on what it shows. Works when the main model supports images or dedicated vision routing is enabled; with neither available it returns a refusal instead of pretending.',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    risk: 'safe',
    parallel: true,
    timeoutMs: 15_000,
    execute: async (args, ctx) => {
      const p = str(args.path);
      if (!ctx.vision) return 'view_image: the current route is text-only (no vision route is active), so the image was not shown. Enable vision in Settings with a vision-capable model, or configure dedicated vision routing.';
      const mime = imageMimeForPath(p);
      if (!mime) return `view_image: ${p} is not a PNG, JPEG, or WebP image.`;
      const buf = readBinaryLayered(ctx.dataDir, p, MAX_IMAGE_BYTES);
      if (!buf) return `view_image: ${p} not found (or over the 5 MB image limit).`;
      return { text: `view_image: ${p} (${mime}, ${buf.length} bytes) — the image itself accompanies this result.`, image: { path: p, mime } } as ToolResult;
    },
  },
  {
    name: 'screenshot',
    description: 'See your own WebUI the way the user does: capture a screenshot of a window route (a hash route like #/ for the Desktop, or #/m/_core/spaces) at a desktop viewport. The PNG is saved under screenshots/ in private L2 and, with vision on, shown to you with this result — use it to check how a module, space, or the Desktop actually renders before calling it done. Viewing only; it cannot click or type.',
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
    description: 'List a folder\u2019s entries: names, whether each is a file or folder, and file sizes. Three layers: L0 is the read-only CA runtime, L1 is editable product source, L2 is private state. With no path, lists the virtual root (L0, L1, L2); L0/\u2026, L1/\u2026 and L2/\u2026 list inside each layer; a bare path resolves inside private L2. Use it to see what exists instead of guessing paths.',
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
    description: 'Write a text file. L2/ or bare paths write private user state directly; L1/ product paths (modules/_core, authoring, starter, root/AGENTS.md) go through the validated system changeset with one file. Use system_edit for a multi-file product change. L0/ paths are refused — the CA runtime is read-only.',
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
    description: 'Restore one shipped module under modules/_core/<name> to the last accepted release. Creates a new recoverable product commit; earlier work stays in product history. GATED.',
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
  // ---- The Desktop tools (Constellation OS Item 3; formerly Dashboard) ----
  // Desktop is the protected homepage: reads are safe, every mutation is
  // GATED, and there is no delete-desktop verb. Writes validate against the
  // live widget registry, the application registry for shortcuts, and every
  // per-instance config against its declaration; they version like every
  // layout write. Existing dashboard_* names remain the migrated equivalents.
  {
    name: 'module_scaffold',
    description: 'What are you making? Create a NEW user module in private L2 from one of six authoring presets: application (routed app + view/store/server/starter tool), settings (Settings-only contributed Settings pane sharing a host.storage note plus an internal example view; no app/launcher), widget (widget-only module with Desktop widget fragment + panel store config; no app/view), extension (extension-only shell command contribution and a fragment in _core/reference’s reference-notes seam; no app/view), service (server-only module + one safe storage-backed tool), or composite (app + Settings pane + widget + menu command + context provider + safe tool sharing state). When preset is omitted, this tool asks "What are you making?" with the six choices and writes nothing — call it again with the chosen preset. Each preset is a complete example tree in the L1 authoring kit, manifest pre-validated, versioned as a private commit, and loaded live under modules/brauk/<name>/. Shell-surface authoring (window host, shell chrome, Settings frame, Dock, Menu Bar) remains reserved for core product work; no preset scaffolds a shell surface. Use this as the first step when building a new module — never hand-copy a template. To change a shipped module, edit L1/_core in place with system_edit instead. Refuses if the name is invalid, the preset is unknown, or the module already exists. GATED: creating a module changes the user’s system.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Module name: lowercase letters, digits, hyphens (e.g. "reading-list"). Becomes the folder name and the <name>_ping starter tool for presets that declare one.' },
        title: { type: 'string', description: 'Display title (optional; defaults to the name in Title Case).' },
        preset: {
          type: 'string',
          enum: ['application', 'settings', 'widget', 'extension', 'service', 'composite'],
          description: 'What are you making? The authoring preset to scaffold. Omit it to get the "What are you making?" question with the six choices (nothing is written until you call again with a preset).',
        },
      },
      required: ['name'],
    },
    risk: 'gated',
    timeoutMs: 30_000,
    execute: async (args, ctx) => scaffoldModule(ctx.dataDir, args),
  },
  {
    name: 'dashboard_get',
    description: 'Read the protected Desktop (homepage) layout — version-2 widgets with stable instance ids and per-instance config, plus app shortcuts — and the registry of widget types and loaded applications modules offer. Desktop is built over time, changed deliberately. Safe.',
    parameters: { type: 'object', properties: {} },
    risk: 'safe',
    timeoutMs: 10_000,
    execute: async (_args, ctx) => {
      const layout = readLayout(ctx.dataDir);
      const registry = [...currentTileRegistry().entries()].map(([type, d]) => ({
        type, title: d.title, description: d.description, icon: d.icon, spans: d.spans,
        multiple: d.multiple, config: d.config, companion: d.companion,
        app: d.companion ? type.slice(0, type.indexOf(':')) : null,
      }));
      const applications = [...currentApplicationRegistry().entries()].map(([id, a]) => ({ id, title: a.title, icon: a.icon }));
      return JSON.stringify({ layout, registry, applications }, null, 2);
    },
  },
  {
    name: 'dashboard_add_tile',
    description: 'Add a widget placement to the Desktop layout (optionally before an existing instance; otherwise appended). The type must be a registered widget type from dashboard_get\'s registry, the span one of its declared spans, and config validated against its declared config fields. Multiple instances are allowed when the widget declares multiple: true; single-instance widgets are refused if already placed. Optionally provide instance (stable id) and config. GATED: the user approves Desktop changes.',
    parameters: {
      type: 'object',
      properties: {
        type: { type: 'string', description: 'Widget type, e.g. "_core/skills:skills"' },
        span: { type: 'number', description: 'Grid columns (1, 2 or 4); must be declared for the type. Defaults to the smallest declared span.' },
        before: { type: 'string', description: 'Instance id to insert before (optional)' },
        instance: { type: 'string', description: 'Stable instance id (optional; generated from the widget id when omitted)' },
        config: { type: 'object', description: 'Per-instance config values matching the widget declaration (optional)' },
      },
      required: ['type'],
    },
    risk: 'gated',
    timeoutMs: 10_000,
    execute: async (args, ctx) => {
      const type = str(args.type);
      const registry = currentTileRegistry();
      const apps = currentApplicationRegistry();
      const decl = registry.get(type);
      if (!decl) throw new Error(`widget type not registered: "${type}" (see dashboard_get for the registry)`);
      const layout = readLayout(ctx.dataDir);
      if (decl.multiple === false && layout.widgets.some((w) => w.type === type)) throw new Error(`widget type is single-instance and already placed: "${type}"`);
      const span = typeof args.span === 'number' ? args.span : decl.spans[0];
      const widgetId = type.split(':')[1] ?? 'widget';
      let instance = str(args.instance);
      if (instance) {
        if (!/^[a-z][a-z0-9-]*$/.test(instance)) throw new Error(`widget instance id invalid: "${instance}"`);
        if (layout.widgets.some((w) => w.instance === instance) || layout.shortcuts.some((s) => s.id === instance)) throw new Error(`instance id already in use: "${instance}"`);
      } else {
        instance = widgetId;
        for (let n = 2; layout.widgets.some((w) => w.instance === instance) || layout.shortcuts.some((s) => s.id === instance); n++) instance = `${widgetId}-${n}`;
      }
      const placement: TilePlacement = { instance, type, span };
      if (args.config !== undefined && args.config !== null) {
        if (typeof args.config !== 'object' || Array.isArray(args.config)) throw new Error('config must be an object');
        placement.config = args.config as Record<string, unknown>;
      }
      const before = str(args.before);
      const at = before ? layout.widgets.findIndex((w) => w.instance === before) : -1;
      if (at >= 0) layout.widgets.splice(at, 0, placement); else layout.widgets.push(placement);
      writeLayout(ctx.dataDir, layout, registry, apps);
      return `added widget ${instance} (${type}, span ${span})${at >= 0 ? ` before ${before}` : ''}. The Desktop now has ${layout.widgets.length} widgets.`;
    },
  },
  {
    name: 'dashboard_remove_tile',
    description: 'Remove one widget placement from the Desktop layout by instance id. The widget type stays registered; the user can re-add it. Sibling instances are untouched. GATED.',
    parameters: { type: 'object', properties: { instance: { type: 'string' } }, required: ['instance'] },
    risk: 'gated',
    timeoutMs: 10_000,
    execute: async (args, ctx) => {
      const layout = readLayout(ctx.dataDir);
      const at = layout.widgets.findIndex((w) => w.instance === str(args.instance));
      if (at < 0) throw new Error(`no widget placement with instance "${str(args.instance)}"`);
      const [removed] = layout.widgets.splice(at, 1);
      writeLayout(ctx.dataDir, layout, currentTileRegistry(), currentApplicationRegistry());
      return `removed widget ${removed.instance} (${removed.type}). The Desktop now has ${layout.widgets.length} widgets.`;
    },
  },
  {
    name: 'dashboard_move_tile',
    description: 'Move a Desktop widget placement before another instance (or to the end when "before" is omitted). GATED.',
    parameters: {
      type: 'object',
      properties: { instance: { type: 'string' }, before: { type: 'string', description: 'Instance to move before; omit to move to the end' } },
      required: ['instance'],
    },
    risk: 'gated',
    timeoutMs: 10_000,
    execute: async (args, ctx) => {
      const layout = readLayout(ctx.dataDir);
      const from = layout.widgets.findIndex((w) => w.instance === str(args.instance));
      if (from < 0) throw new Error(`no widget placement with instance "${str(args.instance)}"`);
      const [moved] = layout.widgets.splice(from, 1);
      const before = str(args.before);
      const to = before ? layout.widgets.findIndex((w) => w.instance === before) : -1;
      if (to >= 0) layout.widgets.splice(to, 0, moved); else layout.widgets.push(moved);
      writeLayout(ctx.dataDir, layout, currentTileRegistry(), currentApplicationRegistry());
      return `moved widget ${moved.instance} to position ${to >= 0 ? to + 1 : layout.widgets.length} of ${layout.widgets.length}.`;
    },
  },
  {
    name: 'dashboard_set_span',
    description: 'Change a Desktop widget placement\'s span (grid columns: 1, 2 or 4 — must be one of the type\'s declared spans). GATED.',
    parameters: {
      type: 'object',
      properties: { instance: { type: 'string' }, span: { type: 'number' } },
      required: ['instance', 'span'],
    },
    risk: 'gated',
    timeoutMs: 10_000,
    execute: async (args, ctx) => {
      const layout = readLayout(ctx.dataDir);
      const widget = layout.widgets.find((w) => w.instance === str(args.instance));
      if (!widget) throw new Error(`no widget placement with instance "${str(args.instance)}"`);
      widget.span = typeof args.span === 'number' ? args.span : widget.span;
      writeLayout(ctx.dataDir, layout, currentTileRegistry(), currentApplicationRegistry());
      return `widget ${widget.instance} (${widget.type}) now spans ${widget.span}.`;
    },
  },
  {
    name: 'dashboard_configure_tile',
    description: 'Set the per-instance config of one Desktop widget placement (replaces the config object; validated against the widget\'s declared config fields and types). Other instances are untouched. GATED.',
    parameters: {
      type: 'object',
      properties: {
        instance: { type: 'string' },
        config: { type: 'object', description: 'Config values matching the widget declaration; use {} to clear overrides' },
      },
      required: ['instance', 'config'],
    },
    risk: 'gated',
    timeoutMs: 10_000,
    execute: async (args, ctx) => {
      const layout = readLayout(ctx.dataDir);
      const widget = layout.widgets.find((w) => w.instance === str(args.instance));
      if (!widget) throw new Error(`no widget placement with instance "${str(args.instance)}"`);
      if (typeof args.config !== 'object' || args.config === null || Array.isArray(args.config)) throw new Error('config must be an object');
      widget.config = args.config as Record<string, unknown>;
      writeLayout(ctx.dataDir, layout, currentTileRegistry(), currentApplicationRegistry());
      return `configured widget ${widget.instance} (${widget.type}).`;
    },
  },
  {
    name: 'dashboard_add_shortcut',
    description: 'Add an application shortcut to the Desktop (pinned by default). The app must be a loaded application module from dashboard_get\'s applications list; one shortcut per app. GATED: the user approves Desktop changes.',
    parameters: {
      type: 'object',
      properties: {
        app: { type: 'string', description: 'Application module id, e.g. "_core/settings"' },
        id: { type: 'string', description: 'Stable shortcut id (optional; generated from the app id when omitted)' },
        title: { type: 'string', description: 'Optional display title override' },
        pinned: { type: 'boolean', description: 'Pin on the Desktop surface (default true)' },
      },
      required: ['app'],
    },
    risk: 'gated',
    timeoutMs: 10_000,
    execute: async (args, ctx) => {
      const app = str(args.app);
      const apps = currentApplicationRegistry();
      if (!apps.has(app)) throw new Error(`shortcut app is not a loaded application: "${app}" (see dashboard_get for the applications list)`);
      const layout = readLayout(ctx.dataDir);
      const existing = layout.shortcuts.find((s) => s.app === app);
      if (existing) throw new Error(`shortcut for app already exists: "${existing.id}" (${app})`);
      let id = str(args.id);
      if (id) {
        if (!/^[a-z][a-z0-9-]*$/.test(id)) throw new Error(`shortcut id invalid: "${id}"`);
        if (layout.widgets.some((w) => w.instance === id) || layout.shortcuts.some((s) => s.id === id)) throw new Error(`shortcut id already in use: "${id}"`);
      } else {
        const base = app.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'app';
        id = base;
        for (let n = 2; layout.widgets.some((w) => w.instance === id) || layout.shortcuts.some((s) => s.id === id); n++) id = `${base}-${n}`;
      }
      const shortcut: DesktopShortcut = { id, app, pinned: typeof args.pinned === 'boolean' ? args.pinned : true };
      if (typeof args.title === 'string' && args.title) shortcut.title = args.title;
      layout.shortcuts.push(shortcut);
      writeLayout(ctx.dataDir, layout, currentTileRegistry(), apps);
      return `added shortcut ${shortcut.id} (${app}, ${shortcut.pinned ? 'pinned' : 'unpinned'}). The Desktop now has ${layout.shortcuts.length} shortcuts.`;
    },
  },
  {
    name: 'dashboard_remove_shortcut',
    description: 'Remove one application shortcut from the Desktop by shortcut id. GATED.',
    parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    risk: 'gated',
    timeoutMs: 10_000,
    execute: async (args, ctx) => {
      const layout = readLayout(ctx.dataDir);
      const at = layout.shortcuts.findIndex((s) => s.id === str(args.id));
      if (at < 0) throw new Error(`no shortcut with id "${str(args.id)}"`);
      const [removed] = layout.shortcuts.splice(at, 1);
      writeLayout(ctx.dataDir, layout, currentTileRegistry(), currentApplicationRegistry());
      return `removed shortcut ${removed.id} (${removed.app}). The Desktop now has ${layout.shortcuts.length} shortcuts.`;
    },
  },
  {
    name: 'dashboard_set_shortcut_pinned',
    description: 'Pin or unpin an application shortcut on the Desktop by shortcut id. GATED.',
    parameters: { type: 'object', properties: { id: { type: 'string' }, pinned: { type: 'boolean' } }, required: ['id', 'pinned'] },
    risk: 'gated',
    timeoutMs: 10_000,
    execute: async (args, ctx) => {
      const layout = readLayout(ctx.dataDir);
      const shortcut = layout.shortcuts.find((s) => s.id === str(args.id));
      if (!shortcut) throw new Error(`no shortcut with id "${str(args.id)}"`);
      if (typeof args.pinned !== 'boolean') throw new Error('pinned must be true or false');
      shortcut.pinned = args.pinned;
      writeLayout(ctx.dataDir, layout, currentTileRegistry(), currentApplicationRegistry());
      return `shortcut ${shortcut.id} (${shortcut.app}) is now ${shortcut.pinned ? 'pinned' : 'unpinned'}.`;
    },
  },
  // ---- Space surface/layout tools (Constellation OS Item 4) ----
  // Reads are safe; every Space mutation is GATED and versioned through the
  // SpacesStore. Spaces are disposable workspaces — Desktop is not a Space
  // and has no delete verb anywhere. Surfaces use the schema-v2 model
  // (app / module-widget / space-native-widget) over Canvas, Focus, Tiling.
  {
    name: 'space_get',
    description: 'Read Spaces: with no space argument, list every Space plus the surface catalog (loaded applications, module widgets, instance rules); with a space, return its versioned surface/layout model (surfaces, mode, focused surface, per-mode placements) and its widget records. Safe.',
    parameters: {
      type: 'object',
      properties: { space: { type: 'string', description: 'Space id (optional; omit to list all spaces)' } },
    },
    risk: 'safe',
    timeoutMs: 10_000,
    execute: async (args, ctx) => {
      const store = new SpacesStore(ctx.dataDir, { modules: () => getActiveHost()?.listModules() ?? [] });
      const modules = getActiveHost()?.listModules() ?? [];
      const catalog = {
        applications: modules.filter((m) => m.status === 'loaded' && m.shell?.application).map((m) => ({ id: m.id, title: m.title, icon: m.icon, instances: m.instances })),
        widgets: modules.flatMap((m) => m.status === 'loaded' ? m.widgets.map((w) => ({ type: `${m.id}:${w.id}`, owner: m.id, widget: w.id, title: w.title, multiple: w.multiple, instances: m.instances })) : []),
      };
      const id = typeof args.space === 'string' ? args.space : '';
      if (!id) return JSON.stringify({ spaces: store.list(), catalog }, null, 2);
      try {
        const space = store.read(id);
        if (!space) throw new Error(`space not found: "${id}"`);
        return JSON.stringify({ space, catalog }, null, 2);
      } catch (err) {
        throw new Error(err instanceof Error ? err.message : 'space read failed');
      }
    },
  },
  {
    name: 'space_create',
    description: 'Create a new Space (a disposable workspace, not the Desktop). Applies a surface/layout model from the start: Canvas mode with an empty surface list. GATED: creating a Space changes the user\'s private layer.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Space id ([a-z0-9-_], starts alphanumeric)' },
        title: { type: 'string', description: 'Display title' },
        icon: { type: 'string', description: 'Material Symbols icon name (optional)' },
        color: { type: 'string', description: 'Accent color #hex (optional)' },
        instructions: { type: 'string', description: 'Standing agent instructions for this Space (optional)' },
      },
      required: ['id'],
    },
    risk: 'gated',
    timeoutMs: 10_000,
    execute: async (args, ctx) => {
      const id = str(args.id);
      if (!SPACE_ID_RE.test(id)) throw new Error(`space id invalid: "${id}"`);
      const store = new SpacesStore(ctx.dataDir, { modules: () => getActiveHost()?.listModules() ?? [] });
      const opts: { icon?: string; color?: string; instructions?: string } = {};
      if (typeof args.icon === 'string' && args.icon) opts.icon = args.icon;
      if (typeof args.color === 'string' && args.color) opts.color = args.color;
      if (typeof args.instructions === 'string') opts.instructions = args.instructions;
      const space = store.create(id, typeof args.title === 'string' && args.title ? args.title : id, opts);
      return `created space ${space.id} "${space.title}" (mode ${space.mode}, ${space.surfaces.length} surfaces). Open it at #/m/_core/spaces?space=${space.id}.`;
    },
  },
  {
    name: 'space_add_surface',
    description: 'Add or update a surface instance in a Space. Kinds: app (full app module owner "<author>/<name>"), module-widget (owner + widget id from a module\'s widgets declaration), or space-native-widget (owner "space", requires the widget file to exist). Singleton declarations are refused when an instance already exists; multi instances must use distinct instance ids. Optional per-mode placement, presentation and config. GATED: changing a Space layout needs user approval.',
    parameters: {
      type: 'object',
      properties: {
        space: { type: 'string' },
        kind: { type: 'string', enum: ['app', 'module-widget', 'space-native-widget'] },
        owner: { type: 'string', description: 'Module id (<author>/<name>) or "space" for a native widget' },
        instance: { type: 'string', description: 'Stable surface instance id (optional; generated from widget/owner when omitted)' },
        widget: { type: 'string', description: 'Module widget id (required for kind module-widget)' },
        config: { type: 'object', description: 'Per-instance configuration object (optional)' },
        presentation: { type: 'object', description: '{ title?, minimized? } (optional)' },
        placement: { type: 'object', description: '{ canvas?, focus?, tiling? } placements (optional)' },
      },
      required: ['space', 'kind', 'owner'],
    },
    risk: 'gated',
    timeoutMs: 10_000,
    execute: async (args, ctx) => {
      const store = new SpacesStore(ctx.dataDir, { modules: () => getActiveHost()?.listModules() ?? [] });
      const spaceId = str(args.space);
      const space = store.read(spaceId);
      if (!space) throw new Error(`space not found: "${spaceId}"`);
      const kind = str(args.kind);
      if (kind !== 'app' && kind !== 'module-widget' && kind !== 'space-native-widget') throw new Error('kind must be app|module-widget|space-native-widget');
      const owner = str(args.owner);
      const widget = str(args.widget);
      let instance = str(args.instance);
      if (instance) {
        if (!/^[a-z0-9][a-z0-9-_]*$/.test(instance)) throw new Error(`surface instance id invalid: "${instance}"`);
      } else {
        const base = (kind === 'module-widget' ? `${widget || 'widget'}-${owner.split('/').pop() ?? 'mod'}` : owner === 'space' ? 'widget' : owner.split('/').pop() ?? 'surface')
          .toLowerCase().replace(/[^a-z0-9-_]+/g, '-').replace(/^-+|-+$/g, '') || 'surface';
        instance = base;
        for (let n = 2; space.surfaces.some((s) => s.instance === instance); n++) instance = `${base}-${n}`;
      }
      const surface: Record<string, unknown> = { instance, owner, kind };
      if (kind === 'module-widget') {
        if (!widget) throw new Error('widget required for kind module-widget');
        surface.widgetId = widget;
      }
      if (args.config !== undefined) {
        if (typeof args.config !== 'object' || args.config === null || Array.isArray(args.config)) throw new Error('config must be an object');
        surface.config = args.config;
      }
      if (args.presentation !== undefined) {
        if (typeof args.presentation !== 'object' || args.presentation === null || Array.isArray(args.presentation)) throw new Error('presentation must be an object');
        surface.presentation = args.presentation;
      }
      if (args.placement !== undefined) {
        if (typeof args.placement !== 'object' || args.placement === null || Array.isArray(args.placement)) throw new Error('placement must be an object');
        const existing = space.surfaces.find((s) => s.instance === instance);
        surface.placement = { ...(existing?.placement ?? {}), ...(args.placement as Record<string, unknown>) };
      }
      const err = validateSpaceSurface(surface);
      if (err) throw new Error(err);
      const next = store.upsertSurface(spaceId, surface);
      if (!next) throw new Error(`space not found: "${spaceId}"`);
      return `placed surface ${instance} (${kind} ${owner}${widget ? `:${widget}` : ''}) in space ${spaceId}; the space now has ${next.surfaces.length} surfaces.`;
    },
  },
  {
    name: 'space_remove_surface',
    description: 'Remove one surface instance from a Space. Native widget surfaces also delete their widget file; module app/widget surfaces only remove the placement. Sibling instances are untouched. GATED.',
    parameters: { type: 'object', properties: { space: { type: 'string' }, instance: { type: 'string' } }, required: ['space', 'instance'] },
    risk: 'gated',
    timeoutMs: 10_000,
    execute: async (args, ctx) => {
      const store = new SpacesStore(ctx.dataDir, { modules: () => getActiveHost()?.listModules() ?? [] });
      const spaceId = str(args.space);
      const instance = str(args.instance);
      const next = store.removeSurface(spaceId, instance);
      if (!next) throw new Error(`no surface "${instance}" in space "${spaceId}"`);
      return `removed surface ${instance} from space ${spaceId}; the space now has ${next.surfaces.length} surfaces.`;
    },
  },
  {
    name: 'space_set_mode',
    description: 'Switch a Space between Canvas, Focus, and Tiling layout modes over the same surface instances. Optionally set the focused surface. Per-mode placements of every surface are preserved unchanged. GATED.',
    parameters: {
      type: 'object',
      properties: {
        space: { type: 'string' },
        mode: { type: 'string', enum: ['canvas', 'focus', 'tiling'] },
        focused: { type: 'string', description: 'Surface instance to focus (optional)' },
      },
      required: ['space', 'mode'],
    },
    risk: 'gated',
    timeoutMs: 10_000,
    execute: async (args, ctx) => {
      const store = new SpacesStore(ctx.dataDir, { modules: () => getActiveHost()?.listModules() ?? [] });
      const spaceId = str(args.space);
      const focusedArg = typeof args.focused === 'string' ? args.focused : undefined;
      const next = store.setMode(spaceId, str(args.mode), focusedArg);
      if (!next) throw new Error(`space not found: "${spaceId}"`);
      return `space ${spaceId} is now in ${next.mode} mode${next.focused ? ` (focused: ${next.focused})` : ''}.`;
    },
  },
  {
    name: 'space_focus',
    description: 'Set the focused surface of a Space to an existing surface instance (or clear it with an empty string). Does not change Canvas placements. GATED.',
    parameters: { type: 'object', properties: { space: { type: 'string' }, instance: { type: 'string', description: 'Surface instance id; empty to clear' } }, required: ['space', 'instance'] },
    risk: 'gated',
    timeoutMs: 10_000,
    execute: async (args, ctx) => {
      const store = new SpacesStore(ctx.dataDir, { modules: () => getActiveHost()?.listModules() ?? [] });
      const spaceId = str(args.space);
      const instance = str(args.instance);
      const next = store.setFocused(spaceId, instance || null);
      if (!next) throw new Error(`space not found: "${spaceId}"`);
      return next.focused ? `space ${spaceId} focused on ${next.focused}.` : `space ${spaceId} has no focused surface.`;
    },
  },
  {
    name: 'shell_list',
    description: 'List the live OS shell catalog: loaded applications with routes, owner-qualified commands (the same vocabulary Menu Bar and Launcher use), and declared context providers with provenance and permitted actions. Read-only: doesn\'t write private state or mutate layout.',
    parameters: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['all', 'apps', 'commands', 'contexts'] },
        query: { type: 'string', description: 'Optional case-insensitive filter' },
      },
      required: [],
    },
    risk: 'safe',
    parallel: true,
    timeoutMs: 10_000,
    execute: async (args) => {
      const modules = getActiveHost()?.listModules() ?? [];
      const kind = str(args.kind) || 'all';
      const q = str(args.query).trim().toLowerCase();
      const hit = (parts: (string | string[])[]) => !q || parts.flat().join(' ').toLowerCase().includes(q);
      const apps = shellAppsFrom(modules).filter((a) => hit([a.id, a.title, a.description]));
      const commands = shellCommandsFrom(modules).filter((c) => hit([c.id, c.title, c.description, c.category, c.keywords]));
      const contexts = shellContextProvidersFrom(modules).filter((c) => hit([c.id, c.title, c.description]));
      const payload: Record<string, unknown> = {};
      if (kind === 'all' || kind === 'apps') payload.apps = apps;
      if (kind === 'all' || kind === 'commands') payload.commands = commands;
      if (kind === 'all' || kind === 'contexts') payload.contextProviders = contexts;
      return capText(JSON.stringify(payload, null, 2), 12_000);
    },
  },
  {
    name: 'shell_open_app',
    description: 'Open a loaded application in the OS shell: focused (default; routes to its app page) or beside the current app in the shell-owned docked pane. Validates the app against the same loaded-application registry as pointer-driven opening; beside is ephemeral and writes no layout or private state. SAFE.',
    parameters: {
      type: 'object',
      properties: {
        app: { type: 'string', description: 'Loaded application module id, e.g. _core/file-explorer' },
        mode: { type: 'string', enum: ['focused', 'beside'] },
      },
      required: ['app'],
    },
    risk: 'safe',
    timeoutMs: 10_000,
    execute: async (args, ctx) => {
      const appId = str(args.app);
      const mode = str(args.mode) || 'focused';
      if (mode !== 'focused' && mode !== 'beside') throw new Error('mode must be focused|beside');
      const info = (getActiveHost()?.listModules() ?? []).find((m) => m.id === appId && m.status === 'loaded' && m.shell?.application);
      if (!info) throw new Error(`not a loaded application: ${appId}`);
      const route = `#/m/${encodeURIComponent(info.author)}/${encodeURIComponent(info.name)}`;
      if (ctx.shellIntent) {
        ctx.shellIntent({ kind: 'open-app', app: info.id, mode });
        return `shell_open_app: opened ${info.title} (${info.id}) ${mode === 'beside' ? 'beside the current app' : `focused at ${route}`}.`;
      }
      return `shell_open_app: validated ${info.title} (${info.id}) ${mode === 'beside' ? 'for beside opening' : `at ${route}`}; no connected window session received the request.`;
    },
  },
  {
    name: 'shell_run_command',
    description: 'Run one declared shell command by its owner-qualified id (e.g. _core/topbar:open-agent-beside) using the same registry, ownership and validation rules as Menu Bar and Launcher. Disabled or undeclared commands refuse. SAFE: no backend data writes or privilege escalation.',
    parameters: {
      type: 'object',
      properties: { command: { type: 'string', description: 'Owner-qualified command id (<author>/<module>:<local-id>)' } },
      required: ['command'],
    },
    risk: 'safe',
    timeoutMs: 10_000,
    execute: async (args, ctx) => {
      const commandId = str(args.command);
      const cmd = shellCommandsFrom(getActiveHost()?.listModules() ?? []).find((c) => c.id === commandId);
      if (!cmd) throw new Error(`undeclared shell command: ${commandId}`);
      if (!cmd.enabled) throw new Error(`shell command is disabled: ${commandId}`);
      if (ctx.shellIntent) {
        ctx.shellIntent({ kind: 'run-command', commandId: cmd.id });
        return `shell_run_command: ran ${cmd.id} (${cmd.title}).`;
      }
      const action = cmd.action.kind === 'route' ? `route ${cmd.action.route}`
        : cmd.action.kind === 'system' ? `system ${cmd.action.system}`
        : `event ${cmd.action.event}`;
      return `shell_run_command: validated ${cmd.id} (${cmd.title}) → ${action}; no connected window session received the request.`;
    },
  },
  {
    name: 'space_set_placement',
    description: 'Set one surface\'s placement for one mode (canvas, focus, or tiling). Only that mode\'s placement changes; the other modes and every other surface keep their saved placements. GATED.',
    parameters: {
      type: 'object',
      properties: {
        space: { type: 'string' },
        instance: { type: 'string' },
        mode: { type: 'string', enum: ['canvas', 'focus', 'tiling'] },
        placement: { type: 'object', description: 'Mode placement: canvas { position?, size?, minimized? }, focus { order? }, tiling { slot?, span? }' },
      },
      required: ['space', 'instance', 'mode', 'placement'],
    },
    risk: 'gated',
    timeoutMs: 10_000,
    execute: async (args, ctx) => {
      const store = new SpacesStore(ctx.dataDir, { modules: () => getActiveHost()?.listModules() ?? [] });
      const spaceId = str(args.space);
      const instance = str(args.instance);
      const mode = str(args.mode);
      if (mode !== 'canvas' && mode !== 'focus' && mode !== 'tiling') throw new Error('mode must be canvas|focus|tiling');
      if (typeof args.placement !== 'object' || args.placement === null || Array.isArray(args.placement)) throw new Error('placement must be an object');
      const space = store.read(spaceId);
      if (!space) throw new Error(`space not found: "${spaceId}"`);
      const existing = space.surfaces.find((s) => s.instance === instance);
      if (!existing) throw new Error(`no surface "${instance}" in space "${spaceId}"`);
      const placement = { ...(existing.placement ?? {}) } as Record<string, unknown>;
      placement[mode] = args.placement;
      const updated: SpaceSurface = { ...existing, placement: placement as SpaceSurface['placement'] };
      const err = validateSpaceSurface(updated);
      if (err) throw new Error(err);
      const next = store.upsertSurface(spaceId, updated);
      if (!next) throw new Error(`space not found: "${spaceId}"`);
      return `surface ${instance} placement for ${mode} updated in space ${spaceId}.`;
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

// Tool registry. Every tool is a manifest: name, description, JSON-schema
// parameters, risk class, and its OWN timeout. Risk class drives the consent
// gate: 'gated' tools hold for the admin's decision before they run.
// All starter tools are confined to L1 — paths resolve against the L1 root
// and escapes are rejected; L1 is not reachable from any tool, by construction.
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { readLayout, writeLayout, currentTileRegistry, type TilePlacement } from './dashboard';

export interface ToolContext {
  dataDir: string;
  runnerUrl?: string;
}

export interface ToolResult {
  text: string;
  sandboxTaskId?: string;
  sandboxExitCode?: number;
}

export interface ToolManifest {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  risk: 'safe' | 'gated';
  timeoutMs: number;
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
    description: 'Read a text file from the workspace.',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    risk: 'safe',
    timeoutMs: 10_000,
    execute: async (args, ctx) => {
      const full = resolveInL1(ctx.dataDir, args.path);
      return fs.readFileSync(full, 'utf8');
    },
  },
  {
    name: 'file_list',
    description: 'List the entries of a workspace folder (defaults to the workspace root): names, whether each is a file or folder, and file sizes. Use it to see what exists instead of guessing paths.',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: [] },
    risk: 'safe',
    timeoutMs: 10_000,
    execute: async (args, ctx) => {
      const rel = typeof args.path === 'string' && args.path ? args.path : '.';
      const full = resolveInL1(ctx.dataDir, rel);
      const entries = fs.readdirSync(full, { withFileTypes: true });
      entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
      const MAX = 500;
      const lines = entries.slice(0, MAX).map((e) => {
        if (e.isDirectory()) return `${e.name}/`;
        let size = -1;
        try { size = fs.statSync(path.join(full, e.name)).size; } catch { /* raced away */ }
        return size >= 0 ? `${e.name} (${size} bytes)` : e.name;
      });
      if (entries.length > MAX) lines.push(`[truncated: ${entries.length - MAX} more entries]`);
      return lines.length ? lines.join('\n') : '(empty folder)';
    },
  },
  {
    name: 'file_write',
    description: 'Write a text file in the workspace, creating folders as needed.',
    parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] },
    risk: 'safe',
    timeoutMs: 10_000,
    execute: async (args, ctx) => {
      const full = resolveInL1(ctx.dataDir, args.path);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, str(args.content));
      return `wrote ${args.path} (${str(args.content).length} chars)`;
    },
  },
  {
    name: 'file_delete',
    description: 'Delete a file from the workspace. This is gated: it holds for the admin\u2019s approval before it runs.',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    risk: 'gated',
    timeoutMs: 10_000,
    execute: async (args, ctx) => {
      const full = resolveInL1(ctx.dataDir, args.path);
      fs.unlinkSync(full);
      return `deleted ${args.path}`;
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
      const res = await fetch(`${ctx.runnerUrl}/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskId, language, code: str(args.code), files, outputs, timeoutMs: 120_000 }),
      });
      if (!res.ok) return `run_code failed: sandbox runner returned HTTP ${res.status}`;
      const data = (await res.json()) as { exitCode: number; stdout: string; stderr: string; outputs: Record<string, string>; timedOut?: boolean };
      // Declared outputs land in the workspace under the task's own folder —
      // the explicit hand-off: nothing else comes back from the sandbox.
      const outDir = path.join(ctx.dataDir, 'workspaces', taskId);
      for (const [name, content] of Object.entries(data.outputs ?? {})) {
        const dest = resolveInL1(ctx.dataDir, path.join('workspaces', taskId, name));
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, content);
      }
      const parts = [
        `exit code: ${data.exitCode}${data.timedOut ? ' (timed out and was stopped)' : ''}`,
        data.stdout ? `stdout:\n${capText(data.stdout, 4000)}` : '',
        data.stderr ? `stderr:\n${capText(data.stderr, 2000)}` : '',
        Object.keys(data.outputs ?? {}).length ? `outputs saved under workspaces/${taskId}/: ${Object.keys(data.outputs).join(', ')}` : '',
        `(output folder: ${outDir})`,
      ].filter(Boolean);
      return { text: parts.join('\n'), sandboxTaskId: taskId, sandboxExitCode: data.exitCode } as ToolResult;
    },
  },
  // ---- The Dashboard tools (Makeover Step 6) -------------------------
  // The homepage is not a disposable space: reads are safe, every
  // mutation is GATED, and there is no delete-dashboard verb. Writes
  // validate against the live tile registry (unknown types and
  // undeclared spans are refused) and version like every layout write.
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

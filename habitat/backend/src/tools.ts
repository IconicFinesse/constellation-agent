// Tool registry. Every tool is a manifest: name, description, JSON-schema
// parameters, risk class, and its OWN timeout. Risk class drives the consent
// gate: 'gated' tools hold for the admin's decision before they run.
// All starter tools are confined to L2 — paths resolve against the L2 root
// and escapes are rejected; L1 is not reachable from any tool, by construction.
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';

export interface ToolContext {
  l2Dir: string;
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

/** Resolve a tool-supplied path inside L2, or throw. The agent's world is
 *  L2; anything that resolves outside it does not exist as far as tools know. */
export function resolveInL2(l2Dir: string, p: unknown): string {
  if (typeof p !== 'string' || p.length === 0) throw new Error('path required');
  const root = path.resolve(l2Dir);
  const full = path.resolve(root, p.replace(/^\/+/, ''));
  if (full !== root && !full.startsWith(root + path.sep)) throw new Error(`path escapes the workspace: ${p}`);
  return full;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export const TOOLS: ToolManifest[] = [
  {
    name: 'file_read',
    description: 'Read a text file from the workspace.',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    risk: 'safe',
    timeoutMs: 10_000,
    execute: async (args, ctx) => {
      const full = resolveInL2(ctx.l2Dir, args.path);
      return fs.readFileSync(full, 'utf8');
    },
  },
  {
    name: 'file_write',
    description: 'Write a text file in the workspace, creating folders as needed.',
    parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] },
    risk: 'safe',
    timeoutMs: 10_000,
    execute: async (args, ctx) => {
      const full = resolveInL2(ctx.l2Dir, args.path);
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
      const full = resolveInL2(ctx.l2Dir, args.path);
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
      const outDir = path.join(ctx.l2Dir, 'workspaces', taskId);
      for (const [name, content] of Object.entries(data.outputs ?? {})) {
        const dest = resolveInL2(ctx.l2Dir, path.join('workspaces', taskId, name));
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, content);
      }
      const parts = [
        `exit code: ${data.exitCode}${data.timedOut ? ' (timed out and was stopped)' : ''}`,
        data.stdout ? `stdout:\n${data.stdout.slice(0, 4000)}` : '',
        data.stderr ? `stderr:\n${data.stderr.slice(0, 2000)}` : '',
        Object.keys(data.outputs ?? {}).length ? `outputs saved under workspaces/${taskId}/: ${Object.keys(data.outputs).join(', ')}` : '',
        `(output folder: ${outDir})`,
      ].filter(Boolean);
      return { text: parts.join('\n'), sandboxTaskId: taskId, sandboxExitCode: data.exitCode } as ToolResult;
    },
  },
];

export function toolByName(name: string): ToolManifest | undefined {
  return TOOLS.find((t) => t.name === name);
}

/** OpenAI-style tools payload for the provider layer. */
export function toolsPayload(): unknown[] {
  return TOOLS.map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }));
}

/** Digest of the manifest set — part of the prompt prefix, so the trail
 *  proves exactly which tool set a turn ran with. */
export function toolManifestDigest(): string {
  const canonical = TOOLS.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters, risk: t.risk, timeoutMs: t.timeoutMs }));
  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex').slice(0, 16);
}

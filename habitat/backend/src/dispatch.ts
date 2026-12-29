// Dispatch: one tool call's lifecycle — gate (if gated), execute under the
// tool's own manifest timeout, report. There is deliberately NO global
// watchdog here: each manifest carries its timeout, and a turn's length is
// the sum of its parts, never a guillotine (Brauk's ruling from v1).
import { ToolManifest, ToolContext } from './tools';
import { GateBroker } from './gate';
import { TrailStep } from './types';
import { noteChange } from './versioning';
import { AbortError } from './errors';

/** Abort semantics (0.92.0): the abort leg of the dispatch race. Never
 *  settles without a signal; rejects with AbortError the moment the
 *  turn's signal aborts (or at once when it already has). */
function abortLeg(signal?: AbortSignal): { leg: Promise<never>; done: () => void } {
  let onAbort: (() => void) | null = null;
  const leg = new Promise<never>((_, reject) => {
    if (!signal) return;
    if (signal.aborted) { reject(new AbortError('tool call aborted')); return; }
    onAbort = () => reject(new AbortError('tool call aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
  });
  // 0.100.1: the settled race releases its listener — a turn with many
  // tool calls no longer piles abort listeners onto the turn's signal.
  return { leg, done: () => { if (onAbort) signal?.removeEventListener('abort', onAbort); } };
}

/** The typed result of a stopped tool call (0.92.0) — the engine maps
 *  it like the timeout case; the window shows non-ok as the error card. */
export const TOOL_STOPPED_TEXT = 'The tool call was stopped before it finished.';

/** Compact one-line argument summary for live cards (0.93.0): the first
 *  of path/file/query/name/url/command, else the first string value,
 *  clipped to 120 chars. The window's argSummary did this from the full
 *  args it never received — dispatch-start carried none, so live cards
 *  read "(none)" until now. */
export function argsSummary(args: Record<string, unknown>): string {
  let s = '';
  for (const k of ['path', 'file', 'query', 'name', 'url', 'command']) {
    if (typeof args[k] === 'string' && (args[k] as string).length > 0) { s = args[k] as string; break; }
  }
  if (!s) {
    const first = Object.values(args).find((v) => typeof v === 'string') as string | undefined;
    s = first ?? '';
  }
  return s.length > 120 ? `${s.slice(0, 119)}…` : s;
}

/** The dispatch statuses (0.98.0): one vocabulary for the trail step, the
 *  `dispatch` event and the window — no worker-local strings, no casts. */
export type DispatchStatus = 'ok' | 'error' | 'held' | 'stopped' | 'timeout';

export interface DispatchEvents {
  /** 0.99.0: the live card gets the arguments up front (JSON text) so an
   *  expanded card is never "(none)" while the tool runs. */
  onDispatchStart: (tool: string, callId: string, argsSummary?: string, argsText?: string) => void;
  onHold: (tool: string, callId: string, reason: string) => void;
  onHoldReleased: (tool: string, callId: string, actor: string, waitMs: number, approved: boolean) => void;
  /** 0.99.0: the outcome text rides the dispatch event too, so the card's
   *  Output pane is true as soon as the call settles. */
  onDispatch: (tool: string, callId: string, status: DispatchStatus, durationMs: number, output?: string) => void;
}

export interface DispatchOutcome {
  resultText: string;
  steps: TrailStep[];
  /** Vision (0.83.0): an image the tool marked for the model
   *  (view_image); the engine records it as the tool message's
   *  imageRef. Null for every other outcome, denials included. */
  image?: { path: string; mime: string } | null;
}

export async function dispatchTool(
  manifest: ToolManifest,
  callId: string,
  turnId: string,
  sessionId: string,
  args: Record<string, unknown>,
  ctx: ToolContext,
  gate: GateBroker,
  events: DispatchEvents,
): Promise<DispatchOutcome> {
  const steps: TrailStep[] = [];
  events.onDispatchStart(manifest.name, callId, argsSummary(args), JSON.stringify(args));

  if (manifest.risk === 'gated') {
    const reason = `${manifest.name} is a gated tool and needs approval before it runs`;
    const holdStart = Date.now();
    steps.push({ kind: 'hold', ts: holdStart, tool: manifest.name, status: reason });
    events.onHold(manifest.name, callId, reason);
    const approved = await gate.request({ callId, turnId, sessionId, tool: manifest.name, args, reason, createdTs: holdStart });
    const waitMs = Date.now() - holdStart;
    steps.push({ kind: 'hold-released', ts: Date.now(), tool: manifest.name, status: approved ? 'approved' : 'denied', durationMs: waitMs });
    events.onHoldReleased(manifest.name, callId, 'admin', waitMs, approved);
    if (!approved) {
      const deniedText = `The admin did not approve this ${manifest.name} call, so it did not run.`;
      events.onDispatch(manifest.name, callId, 'held', waitMs, deniedText);
      return { resultText: deniedText, steps };
    }
  }

  const started = Date.now();
  let status: DispatchStatus = 'ok';
  let resultText: string;
  let sandboxTaskId: string | null = null;
  let sandboxExitCode: number | null = null;
  let image: { path: string; mime: string } | null = null;
  try {
    // Abort semantics (0.92.0): a Stop raced against a running tool ends
    // the call at once. An already-aborted signal (e.g. Stop pressed while
    // the call was parked at the gate) never starts the tool at all.
    if (ctx.signal?.aborted) throw new AbortError('tool call aborted');
    const abort = abortLeg(ctx.signal);
    let raw: string | { text: string; sandboxTaskId?: string | null; sandboxExitCode?: number | null; image?: { path: string; mime: string } | null };
    let toolTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      raw = await Promise.race([
        manifest.execute(args, ctx),
        new Promise<never>((_, reject) => { toolTimer = setTimeout(() => reject(new Error(`tool timed out after ${manifest.timeoutMs}ms`)), manifest.timeoutMs); }),
        abort.leg,
      ]);
    } finally {
      if (toolTimer) clearTimeout(toolTimer);
      abort.done();
    }
    if (typeof raw === 'string') {
      resultText = raw;
    } else {
      resultText = raw.text;
      sandboxTaskId = raw.sandboxTaskId ?? null;
      sandboxExitCode = raw.sandboxExitCode ?? null;
      image = raw.image ?? null;
    }
  } catch (err) {
    if (err instanceof AbortError) {
      status = 'stopped';
      resultText = TOOL_STOPPED_TEXT;
    } else {
      status = err instanceof Error && /timed out/.test(err.message) ? 'timeout' : 'error';
      resultText = `Tool ${manifest.name} failed: ${err instanceof Error ? err.message : 'unknown error'}`;
    }
  }
  const durationMs = Date.now() - started;
  steps.push({ kind: 'dispatch', ts: Date.now(), tool: manifest.name, status, durationMs, sandboxTaskId, sandboxExitCode });
  events.onDispatch(manifest.name, callId, status, durationMs, resultText);
  // Writable-layer versioning: a successful mutation inside the tracked
  // trees (modules/, spaces/) becomes a git commit — fire-and-forget.
  if (status === 'ok' && (manifest.name === 'file_write' || manifest.name === 'file_delete') && typeof args.path === 'string') {
    noteChange(ctx.dataDir, args.path, manifest.name);
  }
  return { resultText, steps, image };
}

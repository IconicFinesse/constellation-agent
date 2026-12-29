// Slash commands (0.101.0): one catalog, served to the window by
// GET /api/commands, so the composer palette and the backend agree on
// what exists. The window renders the catalog; it never hard-codes names.
//
// Kinds:
//   turn   — starts an engine turn via POST /api/chat with `command`
//            (currently only /nudge, mapped to a system instruction on the wire)
//   client — the window executes it locally (retry/stop/new/help/usage)
//   server — a backend action on the session (compact)
//
// `module` is the seam for module-declared commands (phase 2): a future
// manifest `commands:` declaration will merge into this same catalog with
// the owning module named here. Core commands never set it.
export type CommandKind = 'turn' | 'client' | 'server';

export interface CommandSpec {
  name: string;
  /** Argument hint shown beside the name (no core command takes args in 0.101.0). */
  args?: string;
  summary: string;
  kind: CommandKind;
  module?: string;
}

export const CORE_COMMANDS: readonly CommandSpec[] = [
  { name: 'nudge', summary: 'Continue from where the model left off — no new message.', kind: 'turn' },
  { name: 'retry', summary: 'Send your last message again.', kind: 'client' },
  { name: 'stop', summary: 'Stop the turn that is running.', kind: 'client' },
  { name: 'new', summary: 'Start a new session.', kind: 'client' },
  { name: 'compact', summary: 'Compact this session\'s history now.', kind: 'server' },
  { name: 'usage', summary: 'Context, cache and last call for this session.', kind: 'client' },
  { name: 'help', summary: 'List the available commands.', kind: 'client' },
];

/** Parse a leading slash command word. Returns the lowercase name and any
 *  trailing text, or null when the text is not a command candidate (a
 *  slash anywhere but the very start, or no name after it). */
export function parseSlash(text: string): { name: string; rest: string } | null {
  const m = /^\/([A-Za-z][A-Za-z0-9_-]*)(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!m) return null;
  return { name: m[1].toLowerCase(), rest: (m[2] ?? '').trim() };
}

export function findCommand(name: string): CommandSpec | undefined {
  const wanted = name.replace(/^\//, '').toLowerCase();
  return CORE_COMMANDS.find((c) => c.name === wanted);
}

/** Look up the command a chat request names (validated: must name a
 *  turn-kind command, or nothing at all). Returns the spec or null. */
export function commandForChat(name: unknown): CommandSpec | null {
  if (name === undefined || name === null) return null;
  if (typeof name !== 'string') return null;
  const spec = findCommand(name);
  if (!spec || spec.kind !== 'turn') return null;
  return spec;
}

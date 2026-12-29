// God-thread continuity core (0.102.0). Pure, adapter-free contracts:
// typed records are built only from validated operations; deterministic
// rendering is a materialized view and never an independently edited truth.
export const CONTINUITY_FORMAT = 'god-thread-v1' as const;

export type ContinuityKind = 'decision' | 'open_thread' | 'correction' | 'fact' | 'artifact' | 'dead_end' | 'anchor';
export type ContinuityStatus = 'active' | 'blocked' | 'waiting_on_user' | 'uncertain' | 'resolved' | 'superseded';

export interface ContinuitySource {
  role: string;
  text: string;
  hash: string;
}

export interface ContinuitySourcePointer {
  message: string;
  hash: string;
  role: string;
}

export interface ContinuityRecord {
  id: string;
  kind: ContinuityKind;
  status: ContinuityStatus;
  text: string;
  sources: ContinuitySourcePointer[];
  supersedes?: string[];
  supersededBy?: string[];
}

export interface ContinuityState {
  revision: number;
  nextId: number;
  records: ContinuityRecord[];
}

export interface ContinuityAdd {
  kind: ContinuityKind;
  text: string;
  status?: Exclude<ContinuityStatus, 'resolved' | 'superseded'>;
  sources: string[];
  supersedes?: string[];
}

export interface ContinuityTransition {
  id: string;
  status: 'resolved' | 'blocked' | 'waiting_on_user';
  sources: string[];
}

export interface ContinuityCandidate {
  add: ContinuityAdd[];
  transition: ContinuityTransition[];
}

export function emptyContinuityState(): ContinuityState {
  return { revision: 0, nextId: 1, records: [] };
}

const KINDS: ReadonlySet<string> = new Set(['decision', 'open_thread', 'correction', 'fact', 'artifact', 'dead_end', 'anchor']);
const INITIAL_STATUSES: ReadonlySet<string> = new Set(['active', 'blocked', 'waiting_on_user', 'uncertain']);
const TRANSITION_STATUSES: ReadonlySet<string> = new Set(['resolved', 'blocked', 'waiting_on_user']);

function onlyKeys(obj: Record<string, unknown>, allowed: string[], where: string): void {
  for (const key of Object.keys(obj)) if (!allowed.includes(key)) throw new Error(`unknown field ${key} in ${where}`);
}

function uniqueIds(value: unknown, where: string, what: string, required: boolean): string[] {
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string' || !v.trim())) throw new Error(`${where}.${what} must be an array of message or record ids`);
  if (required && value.length === 0) throw new Error(`${where}.${what} requires at least one source`);
  if (new Set(value).size !== value.length) throw new Error(`${where}.${what} contains a duplicate source or id`);
  return value as string[];
}

function sourceIds(value: unknown, where: string): string[] {
  return uniqueIds(value, where, 'sources', true);
}

export function parseContinuityCandidate(raw: string): ContinuityCandidate {
  let value: unknown;
  try {
    const trimmed = raw.trim();
    const unfenced = trimmed.startsWith('```') ? trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '') : trimmed;
    value = JSON.parse(unfenced);
  } catch {
    throw new Error('continuity output is not valid JSON');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('continuity output must be a JSON object');
  const obj = value as Record<string, unknown>;
  onlyKeys(obj, ['add', 'transition'], 'continuity output');
  if (!Array.isArray(obj.add) || !Array.isArray(obj.transition)) throw new Error('continuity output requires add[] and transition[]');
  const add: ContinuityAdd[] = obj.add.map((rawItem, index) => {
    const where = `add[${index}]`;
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) throw new Error(`${where} must be an object`);
    const item = rawItem as Record<string, unknown>;
    onlyKeys(item, ['kind', 'text', 'status', 'sources', 'supersedes'], where);
    if (typeof item.kind !== 'string' || !KINDS.has(item.kind)) throw new Error(`${where}.kind is invalid`);
    if (typeof item.text !== 'string' || !item.text.trim()) throw new Error(`${where}.text is required`);
    if (item.status !== undefined && (typeof item.status !== 'string' || !INITIAL_STATUSES.has(item.status))) throw new Error(`${where}.status is invalid`);
    const srcs = sourceIds(item.sources, where);
    let supersedes: string[] | undefined;
    if (item.supersedes !== undefined) {
      if (!Array.isArray(item.supersedes) || item.supersedes.some((v) => typeof v !== 'string' || !v.trim()) || item.supersedes.length === 0) throw new Error(`${where}.supersedes must be a non-empty array of record ids`);
      if (new Set(item.supersedes).size !== item.supersedes.length) throw new Error(`${where}.supersedes contains a duplicate superseded id`);
      supersedes = item.supersedes as string[];
    }
    return { kind: item.kind as ContinuityKind, text: item.text, ...(item.status ? { status: item.status as ContinuityAdd['status'] } : {}), sources: srcs, ...(supersedes ? { supersedes } : {}) };
  });
  if (new Set(add.map((item) => JSON.stringify(item))).size !== add.length) throw new Error('continuity output contains a duplicate operation');
  const transition: ContinuityTransition[] = obj.transition.map((rawItem, index) => {
    const where = `transition[${index}]`;
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) throw new Error(`${where} must be an object`);
    const item = rawItem as Record<string, unknown>;
    onlyKeys(item, ['id', 'status', 'sources'], where);
    if (typeof item.id !== 'string' || !item.id.trim()) throw new Error(`${where}.id is required`);
    if (typeof item.status !== 'string' || !TRANSITION_STATUSES.has(item.status)) throw new Error(`${where}.status is invalid`);
    return { id: item.id, status: item.status as ContinuityTransition['status'], sources: sourceIds(item.sources, where) };
  });
  return { add, transition };
}

export function applyContinuityOperations(
  base: ContinuityState,
  candidate: ContinuityCandidate,
  sourceTable: Map<string, ContinuitySource>,
): { state: ContinuityState; added: number } {
  const state: ContinuityState = JSON.parse(JSON.stringify(base)) as ContinuityState;
  const baseIds = new Set(base.records.map((r) => r.id));
  let added = 0;
  const supersededNow = new Set<string>();
  for (const item of candidate.add) {
    const pointers = item.sources.map((id) => {
      const src = sourceTable.get(id);
      if (!src) throw new Error(`unknown source ${id}`);
      return { message: id, hash: src.hash, role: src.role };
    });
    if (item.kind === 'anchor') {
      const texts = item.sources.map((id) => sourceTable.get(id)?.text ?? '');
      if (!texts.some((text) => text.includes(item.text))) throw new Error('an anchor must be an exact substring of a cited source');
    }
    const id = `r${state.nextId}`;
    const supersedes = item.supersedes?.length ? [...item.supersedes] : undefined;
    if (item.kind === 'correction' && !supersedes?.length) throw new Error('a correction must supersede an existing record');
    for (const targetId of supersedes ?? []) {
      if (!baseIds.has(targetId)) throw new Error(`unknown superseded record ${targetId}`);
      if (supersededNow.has(targetId)) throw new Error(`record ${targetId} is superseded twice`);
      const target = state.records.find((r) => r.id === targetId);
      if (!target) throw new Error(`unknown superseded record ${targetId}`);
      if (target.status !== 'active' && target.status !== 'blocked' && target.status !== 'waiting_on_user' && target.status !== 'uncertain') {
        throw new Error(`record ${targetId} is already ${target.status}`);
      }
      target.status = 'superseded';
      target.supersededBy = [...(target.supersededBy ?? []), id];
      supersededNow.add(targetId);
    }
    state.nextId++;
    state.records.push({
      id,
      kind: item.kind,
      text: item.text,
      status: item.status ?? 'active',
      sources: pointers,
      ...(supersedes ? { supersedes } : {}),
    });
    added++;
  }
  const transitioned = new Set<string>();
  for (const transition of candidate.transition) {
    if (!['resolved', 'blocked', 'waiting_on_user'].includes(transition.status)) throw new Error('invalid thread status transition');
    if (transitioned.has(transition.id)) throw new Error(`record ${transition.id} has multiple transition`);
    const target = state.records.find((r) => r.id === transition.id);
    if (!baseIds.has(transition.id) || !target) throw new Error(`unknown transition target ${transition.id}`);
    if (target.kind !== 'open_thread') throw new Error(`only an open_thread can transition: ${transition.id} is ${target.kind}`);
    if (target.status === 'resolved' || target.status === 'superseded') throw new Error(`record ${transition.id} is already ${target.status}`);
    const evidence = transition.sources.map((id) => {
      const src = sourceTable.get(id);
      if (!src) throw new Error(`unknown source ${id}`);
      return { message: id, hash: src.hash, role: src.role };
    });
    if (!evidence.length) throw new Error(`transition ${transition.id} requires source evidence`);
    target.status = transition.status;
    for (const pointer of evidence) {
      if (!target.sources.some((s) => s.message === pointer.message && s.hash === pointer.hash)) target.sources.push(pointer);
    }
    transitioned.add(transition.id);
  }
  if (added || transitioned.size) state.revision++;
  return { state, added };
}

export function renderContinuity(state: ContinuityState, opts: { coversUntil: number; legacyDigest?: string }): string {
  const lines = [
    `[god-thread v1 · covers ${opts.coversUntil} messages]`,
    'The raw session history remains complete. Recover exact details with thread_search and thread_read.',
  ];
  const sections: [string, ContinuityKind[]][] = [
    ['Decisions and corrections', ['decision', 'correction']],
    ['Open threads', ['open_thread']],
    ['Artifacts and facts', ['artifact', 'fact']],
    ['Dead ends', ['dead_end']],
    ['Exact anchors', ['anchor']],
  ];
  for (const [heading, kinds] of sections) {
    const rows = state.records.filter((r) => r.status !== 'resolved' && r.status !== 'superseded' && kinds.includes(r.kind));
    if (!rows.length) continue;
    lines.push('', heading);
    for (const r of rows) {
      const row: Record<string, unknown> = {
        id: r.id,
        kind: r.kind,
        status: r.status,
        text: r.text,
        sources: r.sources.map((s) => s.message),
      };
      if (r.supersedes?.length) row.supersedes = r.supersedes;
      lines.push(JSON.stringify(row));
    }
  }
  if (opts.legacyDigest) lines.push('', '[legacy digest]', opts.legacyDigest);
  return lines.join('\n');
}

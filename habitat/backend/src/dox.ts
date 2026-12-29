// DOX — the AGENTS.md discipline, integrated (2026-12-17, owner-approved).
// DOX itself is upstream's framework (agent0ai/dox, MIT): a hierarchy of
// AGENTS.md files where the root is the project rail, child docs own
// subtrees, the agent reads the chain root→target before editing, and
// updates the nearest doc after meaningful changes. This module is the
// engine's half of that discipline for the writable layer:
//
//   - seedLayerRail: L1's root AGENTS.md, written once when absent and
//     never overwritten (the dashboard layout's seeding rule). Edits by
//     the user or the agent are theirs; Time Travel versions the trees,
//     and this file rides the layer like profile.json does.
//   - buildDoxContext: the chain for a turn — the L1 rail always, plus
//     the situated doc when the turn sits in a space or on a bench —
//     assembled deterministically by the engine and injected transiently
//     (after the stable prefix, like every other context block), so the
//     agent works with the applicable contracts in front of it instead
//     of relying on memory. Bounded like memory: per-doc and total caps.
import * as fs from 'fs';
import * as path from 'path';

export const LAYER_RAIL = `# AGENTS.md — the private layer (L2) rail

This is L2, the lived-in private layer. It runs on DOX: AGENTS.md files
are binding work contracts for their subtrees.

## Read before editing

1. Read this rail and the product rail at L1/root/AGENTS.md.
2. Walk from here to the tree you will touch and read every AGENTS.md
   along the route; the nearest doc is the local contract.
3. If docs conflict, the closer doc governs local details.

## Update after editing

Every meaningful change requires a DOX pass: update the closest owning
AGENTS.md when purpose, scope, contracts, structure, or operating rules
change; refresh affected indexes; remove stale text immediately.

## This layer — private, never pushed

- \`modules/<author>/<name>/\` — your own modules (never \`_core\`).
- \`spaces/\` — your spaces and their records/widgets.
- \`skills/\` — know-how; each is its own SKILL.md.
- \`memory/\` — canonical memory. Edit entries through the memory door.
- \`starforge/\` — bench records and briefs.
- \`brauk/\` — the user's home. Act as he directs.
- \`dashboard/\` — homepage layout record. No delete verb exists.
- \`workspaces/\`, \`uploads/\` — sandbox outputs and user attachments.
- \`sessions/\`, \`engine-log/\` — system records. Never hand-edit.
- \`.service/\` — auth and provider keys. Never read, write, copy, or export.
- \`.module-cache/\`, \`.system-state/\`, \`.git/\` — generated machinery.

## The other layers

L1 (the editable system layer) holds shipped \`_core\` modules, the
authoring kit, starter assets, and the product rail at
\`L1/root/AGENTS.md\`. Change product files through validated system
changesets (\`system_edit\`, or routed file tools), never by hand-copying
a module into L2. L0 is the read-only factory seed and recovery source.

## Child DOX Index

- \`modules/<author>/<name>/AGENTS.md\` — each private module's contract.
- \`L1/authoring/development/SKILL.md\` — the authoring kit.
`;

export function seedLayerRail(dataDir: string): boolean {
  const file = path.join(dataDir, 'AGENTS.md');
  try {
    fs.writeFileSync(file, LAYER_RAIL, { flag: 'wx' });
    return true;
  } catch {
    // One-time exact migration of the unchanged 0.81-era seeded rail.
    try {
      if (fs.readFileSync(file, 'utf8') === LEGACY_LAYER_RAIL) {
        fs.writeFileSync(file, LAYER_RAIL, 'utf8');
        return true;
      }
    } catch { /* absent or unreadable: not ours to force */ }
    return false; // exists (the normal case) or unwritable — either way, not ours to force
  }
}

const LEGACY_LAYER_RAIL = `# AGENTS.md — the writable layer (L1) rail

This layer runs on DOX: AGENTS.md files are binding work contracts for
their subtrees. This file is the root contract for everything in L1.

## Read before editing

1. Read this rail.
2. Walk from here to the tree you will touch and read every AGENTS.md
   along the route; the nearest doc is the local contract.
3. If docs conflict, the closer doc governs local details — but no
   child doc may weaken this rail.

## Update after editing

Every meaningful change requires a DOX pass before the work is done:
update the closest owning AGENTS.md when purpose, scope, contracts,
structure, or operating rules change; refresh any index that names
what changed; remove stale or contradictory text immediately. Small
edits that change no behavior or contract may leave docs unchanged —
the pass still happens.

## This layer

- \`modules/\` — your modules (and the user's). Each carries its own
  AGENTS.md; the authoring kit at \`authoring/\` is the reference for
  building them.
- \`spaces/\` — spaces are data: a folder per space, its instructions
  in its record. A space may carry an AGENTS.md when it grows rules of
  its own.
- \`skills/\` — know-how files; each skill is its own SKILL.md.
- \`memory/\` — the canonical memory files. Entry-level edits only,
  through the memory door, so untouched content survives byte-for-byte.
- \`starforge/\` — bench records and briefs; benches bind 1:1 to modules.
- \`brauk/\` — the user's own home in this layer. His files: read and
  write them as he directs, and treat the tree with care.
- \`dashboard/\` — the homepage layout record. No delete verb exists
  for the dashboard, by design.
- \`workspaces/\` — sandbox run outputs, landed per task.
- \`uploads/\` — files the user attached in chat.
- \`sessions/\`, \`engine-log/\` — the system's records of itself. Never
  hand-edit them; they are how the record tells the truth.
- \`.service/\` — the service corner (auth, provider key). Never read,
  write, or copy it through tools.
- \`.module-cache/\`, \`.git/\` — generated machinery (compile cache,
  Time Travel's repository). Never edit by hand.

## The other layer

L0 is the shipped system: read-only, replaced whole by an update. It
has its own rail at \`L0/AGENTS.md\` and every shipped module carries
its contract there. Read L0 docs for reference; do work in L1.

## Child DOX Index

- \`modules/<author>/<name>/AGENTS.md\` — each module's own contract.
- \`authoring/development/SKILL.md\` — the authoring kit: how modules
  are built here, including their doc discipline.
`;

const DOC_CAP = 1500;
const BLOCK_CAP = 6000;

export interface DoxDoc { display: string; content: string }

/** The AGENTS.md chain from a layer root down a relative path: the
 *  root doc first, then each level's doc that exists, nearest last. */
export function readChain(rootDir: string, relParts: string[], prefixLabel = 'L2'): DoxDoc[] {
  const docs: DoxDoc[] = [];
  let cur = rootDir;
  let display = prefixLabel;
  const rootDoc = readDoc(path.join(cur, 'AGENTS.md'), `${prefixLabel}/AGENTS.md`);
  if (rootDoc) docs.push(rootDoc);
  for (const part of relParts) {
    cur = path.join(cur, part);
    display = `${display}/${part}`;
    const doc = readDoc(path.join(cur, 'AGENTS.md'), `${display}/AGENTS.md`);
    if (doc) docs.push(doc);
  }
  return docs;
}

function readDoc(file: string, display: string): DoxDoc | null {
  try {
    const content = fs.readFileSync(file, 'utf8');
    return content.trim() ? { display, content: content.replace(/\s+$/, '') } : null;
  } catch {
    return null;
  }
}

function capDoc(content: string): string {
  return content.length > DOC_CAP ? `${content.slice(0, DOC_CAP)}\n[truncated — read the file for the rest]` : content;
}

/** The [dox] transient block for a turn: the L1 rail, plus the situated
 *  chain when the turn sits in a space or on a bench. Null when no rail
 *  exists (a layer that predates seeding and could not be seeded). */
export function buildDoxContext(deps: { dataDir: string; spaceId?: string; benchId?: string }): { text: string; note: string } | null {
  const docs: DoxDoc[] = [];
  const productRail = readDoc(path.join(deps.dataDir, 'system', 'root', 'AGENTS.md'), 'L1/root/AGENTS.md');
  if (productRail) docs.push(productRail);
  docs.push(...readChain(deps.dataDir, []));
  if (!docs.length) return null;
  const seen = new Set(docs.map((d) => d.display));
  const addChain = (relParts: string[]): void => {
    for (const doc of readChain(deps.dataDir, relParts)) {
      if (!seen.has(doc.display)) { seen.add(doc.display); docs.push(doc); }
    }
  };
  if (deps.spaceId) addChain(['spaces', deps.spaceId]);
  if (deps.benchId) addChain(['starforge', 'benches', deps.benchId]);

  const parts = docs.map((d) => `— ${d.display} —\n${capDoc(d.content)}`);
  let text = `This habitat runs on DOX — AGENTS.md files are binding contracts for their subtrees. The chain for where you are working:\n\n${parts.join('\n\n')}`;
  if (text.length > BLOCK_CAP) text = `${text.slice(0, BLOCK_CAP)}\n[dox block truncated — read the chain files for the rest]`;
  return { text, note: `${docs.map((d) => d.display).join(' + ')} · ${text.length} chars` };
}

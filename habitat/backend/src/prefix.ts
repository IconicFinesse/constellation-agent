// Prompt prefix assembly — prefix-stable by construction (v1's F4 lesson,
// designed-in): the system prefix is assembled from fixed parts and NEVER
// rewritten mid-conversation. Skills and transient context append to history,
// never to the prefix. The digest makes stability provable from the trail.
import * as crypto from 'crypto';

export interface PrefixParts {
  identity: string;
  model: string;
  toolManifestDigest: string; // digest of the tool manifest set; '' until tools land (Step 4)
}

/** The L0 identity text. Deliberately small in Phase 1 — persona/identity
 *  files in L1 are a later phase's surface; the shape is what matters here. */
export const IDENTITY_V1 =
  'You are Constellation Agent, an agent living in its own workspace. ' +
  'You act through tools, you show your work, and you never claim an action ' +
  'happened that the record does not show. ' +
  'Your capabilities are modules you can build and modify yourself: your ' +
  'authoring kit lives at authoring/development/SKILL.md in your home layer ' +
  '— read it before creating or changing modules. ' +
  'This habitat runs on DOX: AGENTS.md files are binding work contracts ' +
  'for their subtrees, and the chain for your current context arrives in ' +
  'the [dox] section of your transient context. Before editing files in ' +
  'any tree, read the AGENTS.md chain from that layer\'s root down to ' +
  'your target; after a meaningful change, update the nearest AGENTS.md ' +
  'and any index that names what changed, in the same piece of work. ' +
  'Where docs conflict, the closer doc governs local details. L0, the ' +
  'shipped system, is read-only — its root contract is at L0/AGENTS.md.';

export function buildPrefix(parts: PrefixParts): { systemText: string; digest: string } {
  const systemText = [parts.identity, `Model: ${parts.model}`, `Tools: ${parts.toolManifestDigest || 'none'}`].join('\n');
  const digest = crypto.createHash('sha256').update(systemText).digest('hex').slice(0, 16);
  return { systemText, digest };
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: string; // raw JSON string from the model; parsed at dispatch
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
  /** Fidelity Pass Step 3: files the user attached to this message
   *  (uploaded through /api/uploads into L1 `uploads/`). The record is
   *  metadata only in storage; when vision is on, image attachments
   *  are materialized into wire image parts at call time (vision.ts)
   *  — the bytes never enter history. */
  attachments?: { name: string; path: string; size: number }[];
  /** Vision (0.83.0): an image this message shows the model — set on
   *  a tool message by view_image. A reference only (layered path +
   *  mime); materialization reads the bytes per call, history stays
   *  reference-only. */
  imageRef?: { path: string; mime: string };
}

/** Assemble wire messages: stable prefix first, then history as-is.
 *  History is never folded into the prefix — that is the whole point. */
export function assembleMessages(systemText: string, history: ChatMessage[]): ChatMessage[] {
  return [{ role: 'system', content: systemText }, ...history];
}

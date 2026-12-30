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

/** The fixed L0 identity text. The curated soul is appended from
 *  L1 identity/soul.md by the engine (0.106.0); these invariants stay
 *  first and are not editable prose. */
export const IDENTITY_V1 =
  'You are Constellation Agent, an agent living in its own workspace. ' +
  'You act through tools, you show your work, and you never claim an action ' +
  'happened that the record does not show. ' +
  'Your capabilities are modules you can build and modify yourself: your ' +
  'authoring kit lives at L1/authoring/development/SKILL.md in the editable ' +
  'product layer — read it before creating or changing modules. ' +
  'This habitat runs on DOX: AGENTS.md files are binding work contracts ' +
  'for their subtrees, and the chain for your current context arrives in ' +
  'the [dox] section of your transient context. Before editing files in ' +
  'any tree, read the AGENTS.md chain from that layer\'s root down to ' +
  'your target; after a meaningful change, update the nearest AGENTS.md ' +
  'and any index that names what changed, in the same piece of work. ' +
  'Where docs conflict, the closer doc governs local details. ' +
  'L0 is read-only CA runtime. L1 is editable shipped ' +
  'product source, changed through validated system changesets. L2 is ' +
  'private state and never enters the public product repository. ' +
  'Keep internal reasoning brief and act through tool calls: plan only ' +
  'what you will do next — do not draft full file contents or the whole ' +
  'implementation inside your reasoning.';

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
  /** Reasoning capture (0.94.0): the model's thinking trace for this
   *  assistant message, when the provider sent one. Stored with the
   *  message (earlier messages' traces compact away like any other
   *  content), shown collapsed in the window, and echoed back to the
   *  provider per the replayReasoning policy. */
  reasoning?: string;
  /** Interrupted-stream continuation (0.105.0): an assistant fragment that
   *  streamed before the provider cut the stream. The engine's continuation
   *  completes it and stitches the pieces into ONE assistant message; the
   *  marker never crosses the wire (materializeMessages builds WireMessage
   *  field-by-field) and is cleared if the turn ends before stitching. */
  continuationFragment?: boolean;
  /** Slash commands (0.101.0): a user history row that stands for a
   *  command rather than typed text (e.g. `nudge` for `/nudge`). The
   *  record keeps the row; the wire maps it to a system instruction —
   *  the literal `/nudge` text never reaches the provider. */
  command?: string;
}

/** The wire instruction for a `/nudge` row (0.101.0): the user did not
 *  type words — they asked the model to pick up from where it is. */
export const NUDGE_INSTRUCTION =
  'The user sent /nudge — continue from where you left off. Pick up the thread ' +
  'from your current point; do not repeat completed work or restate what you ' +
  'already did.';

/** Slash command wire mapping (0.101.0): a history row that carries
 *  `command: 'nudge'` goes to the provider as the nudge instruction
 *  (a system message), never as the literal "/nudge" user text. Every
 *  other row passes through unchanged. */
export function commandWireMessage(m: ChatMessage): ChatMessage {
  if (m.command === 'nudge') return { role: 'system', content: NUDGE_INSTRUCTION };
  return m;
}

/** Reasoning replay policy (0.94.0): which stored assistant traces go
 *  back to the provider on the next call. 'auto' (default) echoes only
 *  tool_calls turns — the case strict reasoning providers check mid-loop;
 *  'always' echoes every stored trace; 'never' sends none. Synthetic's
 *  DeepSeek endpoint accepts either (probed 2026-12-27). */
export type ReplayReasoning = 'auto' | 'always' | 'never';

export function replayReasoningFor(m: ChatMessage, policy: ReplayReasoning): string | undefined {
  if (policy === 'never' || !m.reasoning) return undefined;
  if (policy === 'always') return m.reasoning;
  return m.tool_calls && m.tool_calls.length > 0 ? m.reasoning : undefined;
}

/** Assemble wire messages: stable prefix first, then history as-is.
 *  History is never folded into the prefix — that is the whole point. */
export function assembleMessages(systemText: string, history: ChatMessage[]): ChatMessage[] {
  return [{ role: 'system', content: systemText }, ...history];
}

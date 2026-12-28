// Reasoning capture and display (0.94.0, item 8) — provider dialect parsing,
// engine storage on the assistant message, the live reasoning event, and
// the replayReasoning policy. fetch is stubbed; chatFn is faked for engine.
import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { streamChat, storeProviderKey, CallResult } from '../src/provider';
import { loadConfig, CONFIG_DEFAULTS } from '../src/config';
import { runTurn } from '../src/engine';
import { replayReasoningFor, ChatMessage } from '../src/prefix';
import { ToolManifest, TOOLS } from '../src/tools';
import { TrailStore } from '../src/trail';
import { TurnEvent } from '../src/types';

function fixture(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-reason-'));
  assert.equal(storeProviderKey(dir, 'test-key-123456'), true);
  return dir;
}

function sse(frames: string[]): Response {
  const enc = new TextEncoder();
  return new Response(new ReadableStream<Uint8Array>({
    start(c) { for (const f of frames) c.enqueue(enc.encode(f)); c.close(); },
  }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

const frame = (obj: unknown): string => `data: ${JSON.stringify(obj)}\n\n`;
const fast = { retryBaseMs: 1, retryMaxMs: 5, stallMs: 5_000 };
const facts = { ttftMs: 10, generationMs: 20, promptTokens: 100, cachedTokens: 0, completionTokens: 20, providerHost: 'test', httpStatus: 200, finishReason: 'stop', attempts: 1 };

test('reasoning deltas are read in all three dialects and streamed via onReasoning', async () => {
  for (const field of ['reasoning_content', 'reasoning', 'thinking']) {
    const dir = fixture();
    const fakeFetch = (async () => sse([
      frame({ choices: [{ delta: { [field]: 'step one. ' } }] }),
      frame({ choices: [{ delta: { [field]: 'step two.' } }] }),
      frame({ choices: [{ delta: { content: 'answer' }, finish_reason: 'stop' }] }),
      'data: [DONE]\n\n',
    ])) as unknown as typeof fetch;
    const seen: string[] = [];
    const result = await streamChat({ url: 'https://provider.example/v1/chat', model: 'm', messages: [], dataDir: dir, onReasoning: (t) => seen.push(t), ...fast }, fakeFetch);
    assert.equal(result.reasoning, 'step one. step two.', `dialect ${field}`);
    assert.equal(result.content, 'answer');
    assert.equal(seen.join(''), 'step one. step two.');
  }
});

test('no reasoning field -> result.reasoning is absent and onReasoning never fires', async () => {
  const dir = fixture();
  const fakeFetch = (async () => sse([
    frame({ choices: [{ delta: { content: 'hi' }, finish_reason: 'stop' }] }),
    'data: [DONE]\n\n',
  ])) as unknown as typeof fetch;
  let fired = 0;
  const result = await streamChat({ url: 'https://provider.example/v1/chat', model: 'm', messages: [], dataDir: dir, onReasoning: () => { fired += 1; }, ...fast }, fakeFetch);
  assert.equal(result.reasoning, undefined);
  assert.equal(fired, 0);
});

test('replayReasoningFor: auto echoes tool_calls traces only, always every trace, never none', () => {
  const withTools: ChatMessage = { role: 'assistant', content: '', reasoning: 'plan', tool_calls: [{ id: 'c1', type: 'function', function: { name: 't', arguments: '{}' } }] };
  const plain: ChatMessage = { role: 'assistant', content: 'done', reasoning: 'thought' };
  assert.equal(replayReasoningFor(withTools, 'auto'), 'plan');
  assert.equal(replayReasoningFor(plain, 'auto'), undefined);
  assert.equal(replayReasoningFor(plain, 'always'), 'thought');
  assert.equal(replayReasoningFor(withTools, 'never'), undefined);
  assert.equal(replayReasoningFor({ role: 'assistant', content: 'x' }, 'always'), undefined);
});

test('a turn stores reasoning on the assistant message and emits reasoning deltas live', async () => {
  const dir = fixture();
  const events: TurnEvent[] = [];
  let call = 0;
  const captured: { messages: ChatMessage[] }[] = [];
  const chatFn = (async (opts: { messages: ChatMessage[]; onReasoning?: (t: string) => void }) => {
    call += 1;
    captured.push({ messages: JSON.parse(JSON.stringify(opts.messages)) });
    opts.onReasoning?.('hmm ');
    opts.onReasoning?.('yes');
    return { content: 'final answer', reasoning: 'hmm yes', facts, toolCalls: [] } as CallResult;
  }) as never;
  const out = await runTurn({ cfg: { ...CONFIG_DEFAULTS }, dataDir: dir, chatFn }, { userText: 'hi', emit: (ev) => events.push(ev) });
  assert.equal(out.reply, 'final answer');
  assert.equal(events.filter((e) => e.type === 'assistant-reasoning-delta').map((e) => (e as { text: string }).text).join(''), 'hmm yes');
  assert.equal(call, 1);
  // the stored assistant message carries the reasoning; the first call had none to replay
  const stored = JSON.parse(fs.readFileSync(path.join(dir, 'sessions', `${out.sessionId}.json`), 'utf8'));
  const last = stored.history[stored.history.length - 1];
  assert.equal(last.role, 'assistant');
  assert.equal(last.reasoning, 'hmm yes');
  assert.equal(last.content, 'final answer');
  assert.ok(captured[0].messages.every((m) => !('reasoning' in m)));
});

test('replay policy in a real turn: auto replays only the tool_calls trace, always replays it too, never sends none', async () => {
  for (const [policy, shouldReplay] of [['auto', true], ['always', true], ['never', false]] as const) {
    const dir = fixture();
    const probe: ToolManifest = {
      name: 'probe_reason_tool', description: 'test-only', parameters: { type: 'object', properties: {} },
      risk: 'safe', timeoutMs: 1000, execute: async () => 'tool-ok',
    };
    TOOLS.push(probe);
    try {
      const sent: ChatMessage[][] = [];
      let n = 0;
      const chatFn = (async (opts: { messages: ChatMessage[] }) => {
        n += 1;
        sent.push(JSON.parse(JSON.stringify(opts.messages)));
        if (n === 1) return { content: '', reasoning: 'call the tool', facts, toolCalls: [{ id: 'c1', name: 'probe_reason_tool', arguments: '{}' }] } as CallResult;
        return { content: 'done', reasoning: 'wrapping up', facts, toolCalls: [] } as CallResult;
      }) as never;
      await runTurn({ cfg: { ...CONFIG_DEFAULTS, replayReasoning: policy }, dataDir: dir, chatFn }, { userText: 'go', emit: () => {} });
      // first call: nothing stored yet, no reasoning replayed
      assert.ok(sent[0].every((m) => !('reasoning' in m)), `${policy}: first call replays nothing`);
      // second call messages: [system, user, assistant(tool_calls), tool]
      const second = sent[1];
      const assistantToolCall = second.find((m) => m.role === 'assistant' && m.tool_calls?.length);
      assert.ok(assistantToolCall, `${policy}: assistant tool_calls message present`);
      assert.equal(assistantToolCall.reasoning, shouldReplay ? 'call the tool' : undefined, `${policy}: tool_calls trace replay`);
    } finally {
      const i = TOOLS.indexOf(probe);
      if (i >= 0) TOOLS.splice(i, 1);
    }
  }
});

test('replay policy on a later turn: always echoes a stored plain-assistant trace, auto and never do not', async () => {
  for (const [policy, present] of [['always', true], ['auto', false], ['never', false]] as const) {
    const dir = fixture();
    const sent: ChatMessage[][] = [];
    let n = 0;
    const chatFn = (async (opts: { messages: ChatMessage[] }) => {
      n += 1;
      sent.push(JSON.parse(JSON.stringify(opts.messages)));
      return { content: `r${n}`, reasoning: `thought ${n}`, facts, toolCalls: [] } as CallResult;
    }) as never;
    const cfg = { ...CONFIG_DEFAULTS, replayReasoning: policy };
    const first = await runTurn({ cfg, dataDir: dir, chatFn }, { userText: 'one', emit: () => {} });
    await runTurn({ cfg, dataDir: dir, chatFn }, { userText: 'two', sessionId: first.sessionId, emit: () => {} });
    const second = sent[1];
    const prior = second.find((m) => m.role === 'assistant' && m.content === 'r1');
    assert.ok(prior, `${policy}: prior assistant message present in the next turn`);
    if (present) assert.equal(prior.reasoning, 'thought 1', `${policy}: prior trace echoed`);
    else assert.equal(prior.reasoning, undefined, `${policy}: prior trace not echoed`);
  }
});

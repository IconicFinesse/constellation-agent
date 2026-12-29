// Context hygiene (0.95.0, item 9) — memory injection cap, skills description
// clip, image age limit, hook stability order with the [now] date block, and
// the trail's `cache: cold` note.
import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runTurn } from '../src/engine';
import { loadConfig, CONFIG_DEFAULTS } from '../src/config';
import { materializeMessages } from '../src/vision';
import { TrailStore } from '../src/trail';
import { CallResult } from '../src/provider';
import type { ChatMessage } from '../src/prefix';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-hyg-'));
}

const facts = (promptTokens: number, cachedTokens: number) => ({
  ttftMs: 10, generationMs: 20, promptTokens, cachedTokens, completionTokens: 10,
  providerHost: 'test', httpStatus: 200, finishReason: 'stop', attempts: 1,
});

function capture(): { chatFn: (opts: { messages: unknown[] }) => Promise<CallResult>; sent: { role: string; content: unknown }[][] } {
  const sent: { role: string; content: unknown }[][] = [];
  const chatFn = (async (opts: { messages: { role: string; content: unknown }[] }) => {
    sent.push(JSON.parse(JSON.stringify(opts.messages)));
    return { content: 'ok', facts: facts(100, 0), toolCalls: [] } as CallResult;
  }) as never;
  return { chatFn, sent };
}

test('config: memoryInjectMaxChars defaults 12_000 and visionMaxAgeMessages 12; both parse from config.json', () => {
  const dir = tmpDir();
  assert.equal(loadConfig(dir).memoryInjectMaxChars, 12_000);
  assert.equal(loadConfig(dir).visionMaxAgeMessages, 12);
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ memoryInjectMaxChars: 500, visionMaxAgeMessages: 4 }));
  const cfg = loadConfig(dir);
  assert.equal(cfg.memoryInjectMaxChars, 500);
  assert.equal(cfg.visionMaxAgeMessages, 4);
});

test('memory over the cap is truncated, clipped and announced — never silently', async () => {
  const dir = tmpDir();
  const { chatFn, sent } = capture();
  const big = Array.from({ length: 400 }, (_, i) => `- entry ${i}: ${'z'.repeat(40)}`).join('\n'); // ~20k chars
  await runTurn(
    {
      cfg: { ...CONFIG_DEFAULTS, memoryInjectMaxChars: 500 },
      dataDir: dir, chatFn,
      memoryFiles: () => [{ name: 'MEMORY.md', content: big }],
    },
    { userText: 'hi', emit: () => {} },
  );
  const memMsg = sent[0].find((m) => typeof m.content === 'string' && (m.content as string).startsWith('[memory: MEMORY.md]'));
  assert.ok(memMsg, 'the memory block is present');
  const text = memMsg.content as string;
  assert.ok(text.includes('(memory truncated at 500 chars)'), 'the cut is announced');
  // the block is capped: header + clipped body + note ≈ cap + note
  assert.ok(text.length <= 500 + '\n(memory truncated at 500 chars)'.length + 5, `block is bounded (${text.length})`);
});

test('memory within the cap is injected whole with no note', async () => {
  const dir = tmpDir();
  const { chatFn, sent } = capture();
  await runTurn(
    { cfg: { ...CONFIG_DEFAULTS }, dataDir: dir, chatFn, memoryFiles: () => [{ name: 'MEMORY.md', content: '- one fact' }] },
    { userText: 'hi', emit: () => {} },
  );
  const memMsg = sent[0].find((m) => typeof m.content === 'string' && (m.content as string).startsWith('[memory: MEMORY.md]'));
  assert.ok(memMsg);
  assert.ok((memMsg.content as string).includes('- one fact'));
  assert.ok(!(memMsg.content as string).includes('truncated'));
});

test('skills catalog clips descriptions to 60 chars', async () => {
  const dir = tmpDir();
  const { chatFn, sent } = capture();
  const longDesc = 'This description is deliberately far too long for a catalog index line and should be clipped at sixty characters.';
  await runTurn(
    { cfg: { ...CONFIG_DEFAULTS }, dataDir: dir, chatFn, skillCatalog: () => [{ id: 'sk1', name: 'Skill One', description: longDesc }, { id: 'sk2', name: 'Short', description: 'short one' }] },
    { userText: 'hi', emit: () => {} },
  );
  const skillsMsg = sent[0].find((m) => typeof m.content === 'string' && (m.content as string).startsWith('[skills catalog]'));
  assert.ok(skillsMsg);
  const text = skillsMsg.content as string;
  const line = text.split('\n').find((l) => l.includes('(sk1)'))!;
  const desc = line.split(': ').slice(1).join(': ');
  assert.equal(desc.length, 60, 'clipped to exactly 60 chars including the ellipsis');
  assert.ok(desc.endsWith('…'));
  assert.ok(text.includes('(sk2): short one'), 'short descriptions untouched');
  assert.ok(!text.includes('should be clipped at sixty characters'), 'the long tail is gone');
});

test('images older than visionMaxAgeMessages degrade to a note; fresh images still materialize', () => {
  const dir = tmpDir();
  fs.mkdirSync(path.join(dir, 'uploads'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'uploads', 'old.png'), PNG);
  fs.writeFileSync(path.join(dir, 'uploads', 'new.png'), PNG);
  const history: ChatMessage[] = [
    { role: 'user', content: 'old shot', attachments: [{ name: 'old.png', path: 'uploads/old.png', size: PNG.length }] },
  ];
  for (let i = 0; i < 14; i++) history.push({ role: i % 2 ? 'assistant' : 'user', content: `msg ${i}` });
  history.push({ role: 'user', content: 'new shot', attachments: [{ name: 'new.png', path: 'uploads/new.png', size: PNG.length }] });
  const wire = materializeMessages(dir, history, true, 12);
  const parts = (m: { content: unknown }): number => (Array.isArray(m.content) ? (m.content as { type: string }[]).filter((p) => p.type === 'image_url').length : 0);
  assert.equal(parts(wire[0]), 0, 'the old image is not re-sent');
  assert.ok(String(wire[0].content).includes('[image omitted — older than 12 messages]'), 'the old image is announced');
  assert.equal(parts(wire[wire.length - 1]), 1, 'the fresh image still rides the wire');
  // with the cap off (0 = no age limit), the old image comes back
  const noLimit = materializeMessages(dir, history, true, 0);
  assert.equal(parts(noLimit[0]), 1);
});

test('hook order on the first call is memory → skills → DOX → spaces → space → files → bench → [now] → attachments', async () => {
  const dir = tmpDir();
  const { chatFn, sent } = capture();
  await runTurn(
    {
      cfg: { ...CONFIG_DEFAULTS }, dataDir: dir, chatFn,
      spacesRoster: () => [{ id: 'home', title: 'Home', icon: 'home', widgetCount: 1 }],
      spaceInstructions: () => 'SPACE INSTRUCTIONS',
      spaceWidgets: () => [{ id: 'w1', kind: 'clock', title: 'Clock' }],
      memoryFiles: () => [{ name: 'MEMORY.md', content: '- fact' }],
      skillCatalog: () => [{ id: 'sk1', name: 'Skill', description: 'short' }],
      doxChain: () => ({ text: 'DOX TEXT', note: 'dox' }),
      homeSketch: () => ({ text: 'HOME SKETCH', entries: 1 }),
      benchPriming: () => ({ text: 'BENCH PRIMING', note: 'bench' }),
    },
    {
      userText: 'go', spaceId: 'home', benchId: 'b1', emit: () => {},
      attachments: [{ name: 'a.txt', path: 'uploads/a.txt', size: 3 }],
    },
  );
  const msgs = sent[0];
  assert.equal(msgs[0].role, 'system', 'stable prefix first');
  const hookMsgs = msgs.slice(1).filter((m) => m.role === 'system').map((m) => String(m.content));
  const tag = (text: string): string => {
    if (text.startsWith('[memory:')) return 'memory';
    if (text.startsWith('[skills catalog]')) return 'skills';
    if (text.startsWith('[dox]')) return 'dox';
    if (text.startsWith('[spaces]')) return 'spaces';
    if (text.startsWith('[space:')) return 'space';
    if (text.startsWith('[files]')) return 'files';
    if (text === 'BENCH PRIMING') return 'bench';
    if (text.startsWith('[now]')) return 'now';
    if (text.startsWith('[attachments]')) return 'attachments';
    return `other:${text.slice(0, 20)}`;
  };
  assert.deepEqual(hookMsgs.map(tag), ['memory', 'skills', 'dox', 'spaces', 'space', 'files', 'bench', 'now', 'attachments']);
  const now = new Date();
  const ymd = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  assert.equal(hookMsgs.find((t) => t.startsWith('[now]')), `[now] ${ymd}`, 'date-only, local day');
  // the history (user turn) comes after every hook message
  const userIdx = msgs.findIndex((m) => m.role === 'user');
  assert.ok(userIdx > hookMsgs.length, 'hooks sit between the prefix and the history');
});

test('a cold cache on a real prompt lands in the trail as `cache: cold`; a warm one does not', async () => {
  for (const [cached, cold] of [[0, true], [4000, false]] as const) {
    const dir = tmpDir();
    const chatFn = (async () => ({ content: 'ok', facts: facts(20_000, cached), toolCalls: [] })) as never;
    const out = await runTurn({ cfg: { ...CONFIG_DEFAULTS }, dataDir: dir, chatFn }, { userText: 'hi', emit: () => {} });
    const rec = new TrailStore(dir, 500).readAll().find((r) => r.turnId === out.turnId && r.state === 'finished')!;
    const step = rec.steps.find((s) => s.kind === 'assistant-turn')!;
    if (cold) assert.equal(step.note, 'cache: cold');
    else assert.equal(step.note, undefined);
  }
  // small prompts never warn, even with zero cache hits
  const dir = tmpDir();
  const chatFn = (async () => ({ content: 'ok', facts: facts(4_000, 0), toolCalls: [] })) as never;
  const out = await runTurn({ cfg: { ...CONFIG_DEFAULTS }, dataDir: dir, chatFn }, { userText: 'hi', emit: () => {} });
  const rec = new TrailStore(dir, 500).readAll().find((r) => r.turnId === out.turnId && r.state === 'finished')!;
  assert.equal(rec.steps.find((s) => s.kind === 'assistant-turn')!.note, undefined);
});

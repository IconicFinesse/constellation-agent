import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { loadConfig, readProviderOverride, saveProviderOverride, applyProviderOverride, CONFIG_DEFAULTS } from '../src/config';
import { materializeMessages, MAX_IMAGES_PER_CALL } from '../src/vision';
import { toolByName } from '../src/tools';
import { runTurn } from '../src/engine';
import { loadSession } from '../src/sessions';
import type { ChatMessage } from '../src/prefix';
import type { WireMessage } from '../src/provider';
import { CallResult } from '../src/provider';

// 0.83.0 vision: the flag, materialization (history stores references,
// the wire carries bytes), and view_image.

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

function fixtureDir(withUpload = true): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-vision-'));
  if (withUpload) {
    fs.mkdirSync(path.join(dir, 'uploads'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'uploads', 'pic.png'), PNG);
  }
  return dir;
}

const imageParts = (msgs: WireMessage[]): number =>
  msgs.reduce((n, m) => n + (Array.isArray(m.content) ? m.content.filter((p) => p.type === 'image_url').length : 0), 0);

test('vision flag: default off, config.json and the provider override both carry it', () => {
  const dir = fixtureDir(false);
  assert.equal(loadConfig(dir).vision, false);
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ vision: true }));
  assert.equal(loadConfig(dir).vision, true);
  saveProviderOverride(dir, { vision: false });
  assert.equal(readProviderOverride(dir).vision, false);
  const cfg = applyProviderOverride(loadConfig(dir), dir);
  assert.equal(cfg.vision, false, 'the override wins over config.json');
});

test('materialize: an image attachment becomes a wire part; history is never mutated', () => {
  const dir = fixtureDir();
  const history: ChatMessage[] = [
    { role: 'user', content: 'look at this', attachments: [{ name: 'pic.png', path: 'uploads/pic.png', size: PNG.length }] },
  ];
  const before = JSON.stringify(history);
  const wire = materializeMessages(dir, history, true);
  assert.equal(imageParts(wire), 1);
  const parts = wire[0].content as { type: string; text?: string; image_url?: { url: string } }[];
  assert.equal(parts[0].type, 'text');
  assert.equal(parts[0].text, 'look at this');
  assert.ok(parts[1].image_url!.url.startsWith('data:image/png;base64,'));
  assert.equal(JSON.stringify(history), before, 'stored history stays reference-only');
  assert.ok(!before.includes('data:image'), 'no base64 in storage');

  const off = materializeMessages(dir, history, false);
  assert.equal(typeof off[0].content, 'string');
  assert.equal(imageParts(off), 0);
});

test('materialize: caps, missing files, and view_image refs degrade honestly', () => {
  const dir = fixtureDir();
  const many: ChatMessage[] = [];
  for (let i = 0; i < MAX_IMAGES_PER_CALL + 1; i++) {
    fs.writeFileSync(path.join(dir, 'uploads', `p${i}.png`), PNG);
    many.push({ role: 'user', content: `shot ${i}`, attachments: [{ name: `p${i}.png`, path: `uploads/p${i}.png`, size: PNG.length }] });
  }
  const wire = materializeMessages(dir, many, true);
  assert.equal(imageParts(wire), MAX_IMAGES_PER_CALL);
  assert.ok(wire.some((m) => typeof m.content === 'string' && m.content.includes('was not shown')), 'the dropped image is announced');

  const gone: ChatMessage[] = [{ role: 'user', content: 'see', attachments: [{ name: 'gone.png', path: 'uploads/gone.png', size: 3 }] }];
  const wireGone = materializeMessages(dir, gone, true);
  assert.equal(imageParts(wireGone), 0);
  assert.ok(String(wireGone[0].content).includes('could not be shown'));

  const ref: ChatMessage[] = [
    { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'view_image', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'c1', content: 'view_image: uploads/pic.png', imageRef: { path: 'uploads/pic.png', mime: 'image/png' } },
  ];
  const wireRef = materializeMessages(dir, ref, true);
  assert.equal(imageParts(wireRef), 1, 'a view_image result shows the image with the tool message');
});

test('view_image: refuses honestly with vision off; marks the image with it on', async () => {
  const dir = fixtureDir();
  const tool = toolByName('view_image')!;
  const off = await tool.execute({ path: 'uploads/pic.png' }, { dataDir: dir, vision: false });
  assert.ok(String(off).includes('text-only'), String(off));
  const bad = await tool.execute({ path: 'notes.txt' }, { dataDir: dir, vision: true });
  assert.ok(String(bad).includes('not a PNG'), String(bad));
  const missing = await tool.execute({ path: 'uploads/nope.png' }, { dataDir: dir, vision: true });
  assert.ok(String(missing).includes('not found'), String(missing));
  const on = await tool.execute({ path: 'uploads/pic.png' }, { dataDir: dir, vision: true });
  assert.ok(typeof on === 'object' && on.image?.path === 'uploads/pic.png' && on.image?.mime === 'image/png', JSON.stringify(on));
});

const facts = { ttftMs: 10, generationMs: 5, promptTokens: 50, cachedTokens: 0, completionTokens: 7, providerHost: 'test', httpStatus: 200 };

test('a vision turn: the captured wire carries the image; the saved session does not', async () => {
  const dir = fixtureDir();
  let seen: WireMessage[] = [];
  const chatFn = (async (opts: { messages: WireMessage[]; onDelta?: (t: string) => void }) => {
    seen = opts.messages;
    opts.onDelta?.('ok');
    return { content: 'ok', facts, toolCalls: [] } as CallResult;
  }) as never;
  const result = await runTurn(
    { cfg: { ...CONFIG_DEFAULTS, vision: true }, dataDir: dir, chatFn },
    { userText: 'what is this?', attachments: [{ name: 'pic.png', path: 'uploads/pic.png', size: PNG.length }], emit: () => {} },
  );
  assert.equal(imageParts(seen), 1, 'the provider saw the image');
  const note = seen.find((m) => m.role === 'system' && typeof m.content === 'string' && m.content.startsWith('[attachments]'));
  assert.ok(note && String(note.content).includes('shown to you directly'), 'the attachments note speaks vision');
  const session = loadSession(dir, result.sessionId);
  assert.ok(!JSON.stringify(session).includes('data:image'), 'no base64 in the saved session');
});

test('a view_image turn: the second call shows the image right after the tool result', async () => {
  const dir = fixtureDir();
  fs.writeFileSync(path.join(dir, 'chart.png'), PNG);
  const calls: WireMessage[][] = [];
  const chatFn = (async (opts: { messages: WireMessage[]; onDelta?: (t: string) => void }) => {
    calls.push(opts.messages);
    if (calls.length === 1) {
      return { content: '', facts, toolCalls: [{ id: 'c1', name: 'view_image', arguments: JSON.stringify({ path: 'chart.png' }) }] } as CallResult;
    }
    opts.onDelta?.('a chart');
    return { content: 'a chart', facts, toolCalls: [] } as CallResult;
  }) as never;
  await runTurn(
    { cfg: { ...CONFIG_DEFAULTS, vision: true }, dataDir: dir, chatFn },
    { userText: 'look at chart.png', emit: () => {} },
  );
  assert.equal(calls.length, 2);
  assert.equal(imageParts(calls[1]), 1);
  const toolMsg = calls[1].find((m) => m.role === 'tool');
  assert.ok(Array.isArray(toolMsg!.content), 'the image rides the tool message itself');
});

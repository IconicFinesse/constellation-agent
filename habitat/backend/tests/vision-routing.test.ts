// Dedicated vision routing (0.107.0): per-call whole-call routing for
// image-bearing model calls when the main model is text-only.
import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { AddressInfo } from 'net';
import {
  CONFIG_DEFAULTS, loadConfig, readDedicatedVisionConfig, type CaConfig,
} from '../src/config';
import {
  VISION_DEFAULT_CONTEXT_WINDOW, materializeMessages, planCallRoute,
  planImageCandidates,
} from '../src/vision';
import { runTurn, type StreamChatFn } from '../src/engine';
import { saveSession, loadSession, loadPromptSnapshot } from '../src/sessions';
import { TrailStore } from '../src/trail';
import { buildPrefix, IDENTITY_V1, type ChatMessage } from '../src/prefix';
import { storeProviderKey, type CallResult, type WireMessage, type StreamChatOpts } from '../src/provider';
import { toolManifestDigest } from '../src/tools';
import { createServer } from '../src/server';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const facts = { ttftMs: 10, generationMs: 5, promptTokens: 50, cachedTokens: 0, completionTokens: 7, providerHost: 'test', httpStatus: 200, finishReason: 'stop', attempts: 1 };

function tmpDir(withUpload = true): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-vision-routing-'));
  if (withUpload) {
    fs.mkdirSync(path.join(dir, 'uploads'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'uploads', 'pic.png'), PNG);
  }
  return dir;
}

function routedCfg(overrides: Partial<CaConfig> = {}): CaConfig {
  return {
    ...CONFIG_DEFAULTS,
    providerUrl: 'https://main.example.test/v1/chat/completions',
    providerHost: 'main.example.test',
    model: 'main-text-model',
    contextWindow: 512000,
    vision: false,
    visionEnabled: true,
    visionProviderUrl: 'https://vision.example.test/v1/chat/completions',
    visionModel: 'vision-model',
    visionContextWindow: 524288,
    ...overrides,
  };
}

const imageParts = (msgs: { content: unknown }[]): number =>
  msgs.reduce((n, m) => n + (Array.isArray(m.content)
    ? (m.content as { type: string }[]).filter((p) => p.type === 'image_url').length : 0), 0);

test('dedicated config: exact defaults, typed parsing, clamping and fresh disk reads', () => {
  const dir = tmpDir(false);
  const d0 = readDedicatedVisionConfig(dir);
  assert.deepEqual(d0, { visionEnabled: false, visionProviderUrl: '', visionModel: '', visionContextWindow: 0 });
  assert.equal(loadConfig(dir).visionEnabled, false);

  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
    visionEnabled: true, visionProviderUrl: ' https://vision.example.test/v1/chat/completions ', visionModel: ' vision-model ',
    visionContextWindow: 524288,
  }));
  assert.deepEqual(readDedicatedVisionConfig(dir), {
    visionEnabled: true,
    visionProviderUrl: 'https://vision.example.test/v1/chat/completions',
    visionModel: 'vision-model',
    visionContextWindow: 524288,
  });
  const cfg = loadConfig(dir);
  assert.equal(cfg.visionEnabled, true);
  assert.equal(cfg.visionModel, 'vision-model');

  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
    visionEnabled: 'yes', visionProviderUrl: 42, visionModel: {}, visionContextWindow: 'big',
  }));
  assert.deepEqual(readDedicatedVisionConfig(dir), d0);
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ visionContextWindow: 99999999 }));
  assert.equal(loadConfig(dir).visionContextWindow, 10_000_000);
  fs.writeFileSync(path.join(dir, 'config.json'), '{not json');
  assert.deepEqual(readDedicatedVisionConfig(dir), d0);
});

test('route planner: main vision wins, legacy stays text-only, readable images route dedicated', () => {
  const dir = tmpDir();
  const history: ChatMessage[] = [
    { role: 'user', content: 'look', attachments: [{ name: 'pic.png', path: 'uploads/pic.png', size: PNG.length }] },
  ];
  const base = {
    mainModel: 'main-text-model', mainProviderUrl: 'https://main.example.test/v1/chat/completions',
    mainContextWindow: 512000, dedicated: { visionEnabled: true, visionProviderUrl: '', visionModel: 'vision-model', visionContextWindow: 0 },
    dataDir: dir, history, maxAgeMessages: 12,
  };
  const mainOn = planCallRoute({ ...base, mainVision: true });
  assert.equal(mainOn.kind, 'main');
  assert.equal(mainOn.vision, true);
  assert.equal(mainOn.model, 'main-text-model');

  const off = planCallRoute({ ...base, mainVision: false, dedicated: { ...base.dedicated, visionEnabled: false } });
  assert.equal(off.kind, 'main');
  assert.equal(off.vision, false);

  const dedicated = planCallRoute({ ...base, mainVision: false });
  assert.equal(dedicated.kind, 'vision');
  assert.equal(dedicated.model, 'vision-model');
  assert.equal(dedicated.url, base.mainProviderUrl, 'blank dedicated URL reuses main endpoint');
  assert.equal(dedicated.contextWindow, VISION_DEFAULT_CONTEXT_WINDOW);
  assert.equal(dedicated.imageCount, 1);

  const missingDir = tmpDir(false);
  const missing = planCallRoute({ ...base, mainVision: false, dataDir: missingDir });
  assert.equal(missing.kind, 'main');
  assert.equal(missing.vision, false);
});

test('image plan is shared by materialization and preserves the wire shape', () => {
  const dir = tmpDir();
  const history: ChatMessage[] = [
    { role: 'user', content: 'look', attachments: [{ name: 'pic.png', path: 'uploads/pic.png', size: PNG.length }] },
  ];
  const plan = planImageCandidates(dir, history, 12);
  assert.equal(plan.readyCount, 1);
  const wire = materializeMessages(dir, history, true, 12, plan);
  assert.equal(imageParts(wire), 1);
  assert.ok(Array.isArray(wire[0].content));
  assert.equal(JSON.stringify(history).includes('data:image'), false);
});

test('image turn routes dedicated with tools, model-truth prefix, route trail and reference-only session', async () => {
  const dir = tmpDir();
  let seen!: StreamChatOpts;
  const chatFn = (async (opts: StreamChatOpts) => {
    seen = opts;
    opts.onDelta?.('ok');
    return { content: 'ok', facts, toolCalls: [] } as CallResult;
  }) as StreamChatFn;
  const result = await runTurn(
    { cfg: routedCfg(), dataDir: dir, chatFn },
    { userText: 'what is this?', attachments: [{ name: 'pic.png', path: 'uploads/pic.png', size: PNG.length }], emit: () => {} },
  );
  assert.equal(result.outcome, 'answered');
  assert.equal(seen.model, 'vision-model');
  assert.equal(seen.url, 'https://vision.example.test/v1/chat/completions');
  assert.equal(Array.isArray(seen.tools) && seen.tools.length > 0, true, 'tools stay on routed calls');
  assert.equal(imageParts(seen.messages), 1);
  const system = seen.messages[0].content as string;
  assert.ok(system.includes('Model: vision-model'));
  const note = seen.messages.find((m) => m.role === 'system' && typeof m.content === 'string' && m.content.startsWith('[attachments]'));
  assert.ok(note && String(note.content).includes('shown to you directly'));
  const session = loadSession(dir, result.sessionId);
  assert.equal(JSON.stringify(session).includes('data:image'), false);
  const finished = new TrailStore(dir, 500).readAll().find((r) => r.turnId === result.turnId && r.state === 'finished');
  assert.equal(finished?.model, 'vision-model');
  const callStep = finished?.steps.find((s) => s.kind === 'assistant-turn');
  assert.equal(callStep?.route, 'vision');
  assert.equal(callStep?.model, 'vision-model');
  assert.equal(callStep?.contextWindow, 524288);
  const snapshot = loadPromptSnapshot(dir, result.sessionId);
  assert.equal(snapshot?.model, 'vision-model');
  assert.ok(snapshot?.sections[0].text.includes('Model: vision-model'));
});

test('main vision on keeps image calls on main even when dedicated is configured', async () => {
  const dir = tmpDir();
  let seen!: StreamChatOpts;
  const chatFn = (async (opts: StreamChatOpts) => {
    seen = opts;
    return { content: 'ok', facts, toolCalls: [] } as CallResult;
  }) as StreamChatFn;
  await runTurn(
    { cfg: routedCfg({ vision: true }), dataDir: dir, chatFn },
    { userText: 'look', attachments: [{ name: 'pic.png', path: 'uploads/pic.png', size: PNG.length }], emit: () => {} },
  );
  assert.equal(seen.model, 'main-text-model');
  assert.equal(seen.url, 'https://main.example.test/v1/chat/completions');
  assert.equal(imageParts(seen.messages), 1);
});

test('text-only turn with dedicated configured stays main and keeps the main-only digest', async () => {
  const dirs = [tmpDir(false), tmpDir(false)];
  const seen: StreamChatOpts[] = [];
  const make = (cfg: CaConfig) => (async (opts: StreamChatOpts) => {
    seen.push(opts);
    return { content: 'ok', facts, toolCalls: [] } as CallResult;
  }) as StreamChatFn;
  const a = await runTurn({ cfg: routedCfg({ visionEnabled: false, visionModel: '', visionProviderUrl: '', visionContextWindow: 0 }), dataDir: dirs[0], chatFn: make(routedCfg()) }, { userText: 'hello', emit: () => {} });
  const b = await runTurn({ cfg: routedCfg(), dataDir: dirs[1], chatFn: make(routedCfg()) }, { userText: 'hello', emit: () => {} });
  assert.equal(seen[0].model, 'main-text-model');
  assert.equal(seen[1].model, 'main-text-model');
  assert.equal(a.outcome, 'answered');
  assert.equal(b.outcome, 'answered');
  const trail = new TrailStore(dirs[1], 500).readAll();
  const rec = trail.find((r) => r.turnId === b.turnId && r.state === 'finished');
  const expected = buildPrefix({ identity: IDENTITY_V1, model: 'main-text-model', toolManifestDigest: toolManifestDigest() }).digest;
  assert.equal(rec?.prefixDigest, expected);
  assert.equal(rec?.steps.find((s) => s.kind === 'assistant-turn')?.route, 'main');
});

test('a text follow-up stays dedicated while the image is fresh, then returns to main after it ages out', async () => {
  const dir = tmpDir();
  const freshId = 's-fresh';
  saveSession(dir, { id: freshId, createdTs: 1, history: [
    { role: 'user', content: 'image', attachments: [{ name: 'pic.png', path: 'uploads/pic.png', size: PNG.length }] },
  ] });
  const oldId = 's-old';
  const old: ChatMessage[] = [{ role: 'user', content: 'image', attachments: [{ name: 'pic.png', path: 'uploads/pic.png', size: PNG.length }] }];
  for (let i = 0; i < 11; i++) old.push({ role: i % 2 ? 'assistant' : 'user', content: `filler ${i}` });
  saveSession(dir, { id: oldId, createdTs: 1, history: old });
  const seen: StreamChatOpts[] = [];
  const chatFn = (async (opts: StreamChatOpts) => {
    seen.push(opts);
    return { content: 'ok', facts, toolCalls: [] } as CallResult;
  }) as StreamChatFn;
  const fresh = await runTurn({ cfg: routedCfg(), dataDir: dir, chatFn }, { sessionId: freshId, userText: 'follow up', emit: () => {} });
  const aged = await runTurn({ cfg: routedCfg(), dataDir: dir, chatFn }, { sessionId: oldId, userText: 'follow up', emit: () => {} });
  assert.equal(fresh.outcome, 'answered');
  assert.equal(aged.outcome, 'answered');
  assert.equal(seen[0].model, 'vision-model');
  assert.equal(seen[1].model, 'main-text-model');
});

test('mid-turn view_image: main invokes the tool, then the next call routes dedicated with the image', async () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'chart.png'), PNG);
  const seen: StreamChatOpts[] = [];
  const chatFn = (async (opts: StreamChatOpts) => {
    seen.push(opts);
    if (seen.length === 1) {
      return { content: '', facts, toolCalls: [{ id: 'c1', name: 'view_image', arguments: JSON.stringify({ path: 'chart.png' }) }] } as CallResult;
    }
    return { content: 'a chart', facts, toolCalls: [] } as CallResult;
  }) as StreamChatFn;
  const result = await runTurn({ cfg: routedCfg(), dataDir: dir, chatFn }, { userText: 'inspect chart.png', emit: () => {} });
  assert.equal(result.outcome, 'answered');
  assert.equal(seen.length, 2);
  assert.equal(seen[0].model, 'main-text-model');
  assert.equal(seen[1].model, 'vision-model');
  assert.equal(imageParts(seen[1].messages), 1);
  const finished = new TrailStore(dir, 500).readAll().find((r) => r.turnId === result.turnId && r.state === 'finished');
  const routes = finished?.steps.filter((s) => s.kind === 'assistant-turn').map((s) => s.route);
  assert.deepEqual(routes, ['main', 'vision']);
});

test('dedicated failure surfaces the provider error and never retries main', async () => {
  const dir = tmpDir();
  let calls = 0;
  const chatFn = (async () => {
    calls++;
    throw new Error('provider returned HTTP 400: vision model rejected tools');
  }) as StreamChatFn;
  const result = await runTurn(
    { cfg: routedCfg(), dataDir: dir, chatFn },
    { userText: 'look', attachments: [{ name: 'pic.png', path: 'uploads/pic.png', size: PNG.length }], emit: () => {} },
  );
  assert.equal(result.outcome, 'error');
  assert.equal(calls, 1);
  const finished = new TrailStore(dir, 500).readAll().find((r) => r.turnId === result.turnId && r.state === 'finished');
  assert.equal(finished?.model, 'vision-model');
  assert.ok(finished?.steps.some((s) => s.kind === 'turn-error' && s.status?.includes('HTTP 400')));
});

test('both vision paths off preserves legacy text-only wire and view_image refusal', async () => {
  const dir = tmpDir();
  let seen!: StreamChatOpts;
  const chatFn = (async (opts: StreamChatOpts) => {
    seen = opts;
    return { content: 'ok', facts, toolCalls: [] } as CallResult;
  }) as StreamChatFn;
  await runTurn(
    { cfg: routedCfg({ visionEnabled: false, visionModel: '' }), dataDir: dir, chatFn },
    { userText: 'look', attachments: [{ name: 'pic.png', path: 'uploads/pic.png', size: PNG.length }], emit: () => {} },
  );
  assert.equal(seen.model, 'main-text-model');
  assert.equal(imageParts(seen.messages), 0);
  const note = seen.messages.find((m) => m.role === 'system' && typeof m.content === 'string' && m.content.startsWith('[attachments]'));
  assert.ok(note && !String(note.content).includes('shown to you directly'));
});

test('a routed turn compacts against the smaller dedicated window while extraction stays on main', async () => {
  const dir = tmpDir();
  const sessionId = 's-compact-routed';
  saveSession(dir, { id: sessionId, createdTs: 1, history: Array.from({ length: 21 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `filler ${i}` })) });
  const calls: StreamChatOpts[] = [];
  const big = 'x'.repeat(12_000);
  const chatFn = (async (opts: StreamChatOpts) => {
    calls.push(opts);
    if (opts.model === 'vision-model') {
      return { content: 'ok', facts, toolCalls: [] } as CallResult;
    }
    return { content: '{"add":[],"transition":[]}', facts, toolCalls: [] } as CallResult;
  }) as StreamChatFn;
  const result = await runTurn(
    { cfg: routedCfg({ visionContextWindow: 100, compactionThresholdRatio: 0.85, compactionPrepareRatio: 0.7 }), dataDir: dir, chatFn },
    { sessionId, userText: big, attachments: [{ name: 'pic.png', path: 'uploads/pic.png', size: PNG.length }], emit: () => {} },
  );
  assert.equal(result.outcome, 'answered');
  const routedCalls = calls.filter((c) => c.model === 'vision-model');
  assert.equal(routedCalls.length, 1);
  assert.equal(routedCalls[0].url, 'https://vision.example.test/v1/chat/completions');
  const finished = new TrailStore(dir, 500).readAll().find((r) => r.turnId === result.turnId && r.state === 'finished');
  assert.ok(finished?.steps.some((s) => s.kind === 'hook' && s.module === 'core/compaction'), 'smaller deterministic/per-call window crossed compaction threshold');
  const extra = calls.filter((c) => c.model !== 'vision-model');
  for (const c of extra) {
    assert.equal(c.model, 'main-text-model', 'compactor extraction stays on the main model');
    assert.equal(c.url, 'https://main.example.test/v1/chat/completions');
  }
});

test('session usage reports the last invocation actual routed model and context window', async () => {
  const dir = tmpDir(false);
  const trail = new TrailStore(dir, 500);
  const base = { turnId: 't-vision', sessionId: 's-routed', startedTs: 1, endedTs: null, outcome: null, model: 'vision-model', iterations: 0, prefixDigest: 'x', steps: [] };
  trail.append({ ...base, state: 'started' });
  trail.append({
    ...base, state: 'finished', endedTs: 2, outcome: 'answered', iterations: 1, tokens: 70,
    steps: [{ kind: 'assistant-turn', ts: 2, call: facts, route: 'vision', model: 'vision-model', contextWindow: 524288 }],
  });
  const server = createServer(dir);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  try {
    const setup = await fetch(`http://127.0.0.1:${port}/api/auth/setup`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'vision-usage-12345' }),
    });
    const { token } = (await setup.json()) as { token: string };
    const res = await fetch(`http://127.0.0.1:${port}/api/sessions/s-routed/usage`, { headers: { Authorization: `Bearer ${token}` } });
    const body = (await res.json()) as { model: string; contextWindow: number; lastCall: { promptTokens: number } };
    assert.equal(body.model, 'vision-model');
    assert.equal(body.contextWindow, 524288);
    assert.equal(body.lastCall.promptTokens, 50);
  } finally {
    server.close();
    server.closeAllConnections?.();
  }
});

test('/api/admin/vision is authenticated, reports effective state, and malformed config does not break it', async () => {
  const dir = tmpDir(false);
  const server = createServer(dir);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  try {
    const anon = await fetch(`http://127.0.0.1:${port}/api/admin/vision`);
    assert.equal(anon.status, 401);
    const setup = await fetch(`http://127.0.0.1:${port}/api/auth/setup`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'vision-pw-12345' }),
    });
    const { token } = (await setup.json()) as { token: string };
    fs.writeFileSync(path.join(dir, 'config.json'), '{bad json');
    const bad = await fetch(`http://127.0.0.1:${port}/api/admin/vision`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(bad.status, 200);
    const badBody = (await bad.json()) as { active: boolean; dedicated: { enabled: boolean } };
    assert.equal(badBody.active, false);
    assert.equal(badBody.dedicated.enabled, false);
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
      visionEnabled: true, visionProviderUrl: '', visionModel: 'vision-model', visionContextWindow: 0,
    }));
    const res = await fetch(`http://127.0.0.1:${port}/api/admin/vision`, { headers: { Authorization: `Bearer ${token}` } });
    const body = (await res.json()) as Record<string, unknown> & { dedicated: Record<string, unknown> };
    assert.equal(body.ok, true);
    assert.equal(body.mainVision, false);
    assert.equal(body.active, true);
    assert.equal(body.dedicated.enabled, true);
    assert.equal(body.dedicated.configured, true);
    assert.equal(body.dedicated.model, 'vision-model');
    assert.equal(body.dedicated.contextWindow, VISION_DEFAULT_CONTEXT_WINDOW);
    assert.equal(body.dedicated.defaultContextWindow, VISION_DEFAULT_CONTEXT_WINDOW);
  } finally {
    server.close();
    server.closeAllConnections?.();
  }
});

test('/api/chat reads the four vision keys fresh on the next turn without a restart', async () => {
  const dir = tmpDir();
  const providerRequests: { url: string; body: { model: string; messages: WireMessage[] } }[] = [];
  const provider = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model: string; messages: WireMessage[] };
      providerRequests.push({ url: req.url ?? '', body });
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'seen' } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 2 } })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise<void>((r) => provider.listen(0, '127.0.0.1', r));
  const providerPort = (provider.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${providerPort}`;
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
    providerUrl: `${base}/main`, model: 'main-text-model', contextWindow: 512000, vision: false,
    runnerUrl: 'http://127.0.0.1:9', compactionThresholdRatio: 0.99,
  }));
  storeProviderKey(dir, 'test-key-123456');
  const server = createServer(dir);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  try {
    const setup = await fetch(`http://127.0.0.1:${port}/api/auth/setup`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'vision-chat-12345' }),
    });
    const { token } = (await setup.json()) as { token: string };
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
      providerUrl: `${base}/main`, model: 'main-text-model', contextWindow: 512000, vision: false,
      visionEnabled: true, visionProviderUrl: `${base}/vision`, visionModel: 'vision-model', visionContextWindow: 128000,
      runnerUrl: 'http://127.0.0.1:9', compactionThresholdRatio: 0.99,
    }));
    const chat = await fetch(`http://127.0.0.1:${port}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        message: 'what is this', attachments: [{ name: 'pic.png', path: 'uploads/pic.png' }],
      }),
    });
    assert.equal(chat.status, 200);
    const sse = await chat.text();
    assert.ok(sse.includes('"type":"result"'));
    assert.ok(sse.includes('"outcome":"answered"'));
    assert.equal(providerRequests.length, 1);
    assert.equal(providerRequests[0].url, '/vision');
    assert.equal(providerRequests[0].body.model, 'vision-model');
    assert.equal(imageParts(providerRequests[0].body.messages), 1);
  } finally {
    server.close();
    server.closeAllConnections?.();
    provider.close();
    provider.closeAllConnections?.();
  }
});

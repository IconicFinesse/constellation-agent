import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { loadConfig } from '../src/config';
import { applyCompactionMarker, wireTokens } from '../src/compaction';
import { fixedPromptEstimate, runTurn, type StreamChatFn } from '../src/engine';
import { PreparedCompactor, historyMessageHash, historyPrefixHash, preparationStatus, stateForExtractor } from '../src/compactor';
import type { CompactorChatFn } from '../src/compactor';
import { TrailStore } from '../src/trail';
import { loadSession, saveSession, type Session } from '../src/sessions';
import { renderContinuity } from '../src/continuity';
import type { ChatMessage } from '../src/prefix';
import type { CallResult, WireMessage } from '../src/provider';

function dir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-godthread-'));
}

const FACTS = { ttftMs: 1, generationMs: 2, promptTokens: 321, cachedTokens: 10, completionTokens: 17, providerHost: 'stub', httpStatus: 200, finishReason: 'stop', attempts: 1 };

async function waitStatus(dataDir: string, sessionId: string, wanted: string, timeoutMs = 2000): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (preparationStatus(dataDir, sessionId) === wanted) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`preparation did not become ${wanted}; status=${preparationStatus(dataDir, sessionId)}`);
}

function longHistory(): ChatMessage[] {
  const h: ChatMessage[] = [];
  for (let i = 0; i < 12; i++) h.push({ role: i % 2 ? 'assistant' : 'user', content: `m${i} ` + 'y'.repeat(20_000) });
  for (let i = 0; i < 20; i++) h.push({ role: i % 2 ? 'assistant' : 'user', content: `tail ${i}` });
  return h;
}

test('god-thread preparation: 0.70 prepares through the dedicated model without committing or changing history', async () => {
  const dataDir = dir();
  const history = longHistory();
  saveSession(dataDir, { id: 's-prepare', createdTs: 1, history });
  const cfg = loadConfig(dataDir);
  cfg.compactionModel = 'extract-model';
  cfg.compactionPrepareRatio = 0.70;
  const added: ChatMessage = { role: 'user', content: 'go' };
  const est = wireTokens([...history, added], fixedPromptEstimate(cfg.model));
  cfg.contextWindow = Math.floor(est / 0.78);
  const extractModels: string[] = [];
  const mainModels: string[] = [];
  const chatFn: StreamChatFn = async (opts): Promise<CallResult> => {
    if (Array.isArray(opts.tools) && opts.tools.length === 0) {
      extractModels.push(opts.model);
      const envelope = JSON.parse(String(opts.messages.find((m) => m.role === 'user')?.content ?? '{}')) as { new_messages?: { id: string }[] };
      const hasFirst = envelope.new_messages?.some((m) => m.id === 'm:1');
      return {
        content: JSON.stringify({ add: hasFirst ? [{ kind: 'decision', text: 'Keep the raw record.', sources: ['m:1'] }] : [], transition: [] }),
        toolCalls: [], facts: FACTS,
      };
    }
    mainModels.push(opts.model);
    return { content: 'done', toolCalls: [], facts: FACTS };
  };
  const result = await runTurn({ cfg, dataDir, chatFn }, { sessionId: 's-prepare', userText: 'go', emit: () => {} });
  assert.equal(result.outcome, 'answered');
  await waitStatus(dataDir, 's-prepare', 'ready');
  assert.deepEqual(extractModels, ['extract-model', 'extract-model'], 'the dedicated compactor route receives each extractor chunk');
  assert.deepEqual(mainModels, [cfg.model], 'the main reply stays on the normal model');
  const stored = loadSession(dataDir, 's-prepare');
  assert.equal(stored.compactions, undefined, '0.70 preparation does not publish');
  assert.equal(stored.history[0].content, history[0].content, 'raw history remains unchanged');
  const trail = fs.readFileSync(path.join(dataDir, 'engine-log', 'turns.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { turnId: string; state: string; model: string; steps: { call?: { promptTokens?: number } }[] });
  const compact = trail.filter((r) => r.turnId.startsWith('compact-'));
  assert.equal(compact.length, 2, 'standalone started/finished compaction trail pair');
  assert.equal(compact.find((r) => r.state === 'finished')?.model, 'extract-model');
  assert.ok(compact.find((r) => r.state === 'finished')?.steps.some((s) => s.call?.promptTokens === 321), 'provider cost facts are recorded');
  const rawTrail = fs.readFileSync(path.join(dataDir, 'engine-log', 'turns.jsonl'), 'utf8');
  assert.ok(!rawTrail.includes('Keep the raw record.') && !rawTrail.includes('yyyyyyyyyy'), 'the standalone trail records facts and counts, never transcript or record text');
});

test('config: god-thread compaction adds only prepare ratio and nullable compactor model', () => {
  const tmp = dir();
  const defaults = loadConfig(tmp);
  assert.equal(defaults.compactionPrepareRatio, 0.70);
  assert.equal(defaults.compactionModel, null);
  assert.equal(defaults.compactionThresholdRatio, 0.85);
  fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ compactionPrepareRatio: 0.55, compactionModel: '  cheap-extract  ' }));
  const tuned = loadConfig(tmp);
  assert.equal(tuned.compactionPrepareRatio, 0.55);
  assert.equal(tuned.compactionModel, 'cheap-extract');
  fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ compactionPrepareRatio: 2, compactionModel: '   ' }));
  const ignored = loadConfig(tmp);
  assert.equal(ignored.compactionPrepareRatio, 0.70, 'out-of-range ratio ignores back to default');
  assert.equal(ignored.compactionModel, null, 'blank model means default route');
});

test('god-thread commit: a ready candidate publishes at 0.85 with typed state and preserves appended tail', async () => {
  const dataDir = dir();
  const history = longHistory();
  saveSession(dataDir, { id: 's-commit', createdTs: 1, history });
  const cfg = loadConfig(dataDir);
  cfg.compactionPrepareRatio = 0.70;
  const firstEst = wireTokens([...history, { role: 'user', content: 'go' }], fixedPromptEstimate(cfg.model));
  cfg.contextWindow = Math.floor(firstEst / 0.78);
  const mains: WireMessage[][] = [];
  const chatFn: StreamChatFn = async (opts): Promise<CallResult> => {
    if (Array.isArray(opts.tools) && opts.tools.length === 0) {
      const envelope = JSON.parse(String(opts.messages.find((m) => m.role === 'user')?.content ?? '{}')) as { new_messages?: { id: string }[] };
      const hasFirst = envelope.new_messages?.some((m) => m.id === 'm:1');
      return { content: JSON.stringify({ add: hasFirst ? [{ kind: 'decision', text: 'Keep the raw record.', sources: ['m:1'] }] : [], transition: [] }), toolCalls: [], facts: FACTS };
    }
    mains.push(opts.messages);
    return { content: 'done', toolCalls: [], facts: { ...FACTS, promptTokens: null, cachedTokens: null } };
  };
  await runTurn({ cfg, dataDir, chatFn }, { sessionId: 's-commit', userText: 'go', emit: () => {} });
  await waitStatus(dataDir, 's-commit', 'ready');
  const before = loadSession(dataDir, 's-commit').history;
  await runTurn({ cfg, dataDir, chatFn }, { sessionId: 's-commit', userText: 'more pressure ' + 'z'.repeat(200_000), emit: () => {} });
  const stored = loadSession(dataDir, 's-commit');
  assert.equal(stored.compactions?.length, 1);
  const marker = stored.compactions![0];
  assert.equal(marker.format, 'god-thread-v1');
  assert.equal(marker.revision, 1);
  assert.equal(marker.state?.records.length, 1);
  assert.equal(marker.digest, renderContinuity(marker.state!, { coversUntil: marker.coversUntil, ...(marker.legacyDigest ? { legacyDigest: marker.legacyDigest } : {}) }));
  assert.equal(stored.history.slice(0, before.length).map((m) => m.content).join('\n'), before.map((m) => m.content).join('\n'), 'covered raw history is unchanged');
  assert.ok(stored.history.some((m) => m.content.includes('more pressure')), 'messages appended after preparation stay verbatim');
  assert.equal(stored.history.at(-1)?.content, 'done', 'the later assistant reply is appended after the preserved tail');
  const wire = mains[1].map((m) => typeof m.content === 'string' ? m.content : '').join('\n');
  assert.ok(wire.includes('[compacted history]') && wire.includes('Keep the raw record.'), 'the main model receives the typed rendered overlay');
  assert.ok(wire.includes('keep the raw record') === false || wire.includes('Keep the raw record.'));
  const trail = fs.readFileSync(path.join(dataDir, 'engine-log', 'turns.jsonl'), 'utf8');
  assert.ok(trail.includes('"hook":"commit"') && trail.includes('overlay'));
});

type Envelope = {
  current_state: { revision: number; records: { id: string; kind: string; status: string; text: string; sources: string[]; supersedes?: string[] }[] };
  new_messages: { id: string; role: string; origin: string; content: string; truncated: boolean }[];
};

function envelopeOf(opts: Parameters<CompactorChatFn>[0]): Envelope {
  const user = opts.messages.find((m) => m.role === 'user');
  return JSON.parse(typeof user?.content === 'string' ? user.content : '{}') as Envelope;
}

async function waitFor(condition: () => boolean, timeoutMs = 2000): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('condition did not become true before timeout');
}

async function prepareReady(
  p: PreparedCompactor,
  cfg: ReturnType<typeof loadConfig>,
  dataDir: string,
  session: Session,
  boundary: number,
  text = 'Candidate fact.',
): Promise<void> {
  const chatFn: CompactorChatFn = async (opts) => {
    const envelope = envelopeOf(opts);
    return {
      content: JSON.stringify({ add: [{ kind: 'fact', text, sources: [envelope.new_messages[0].id] }], transition: [] }),
      toolCalls: [], facts: FACTS,
    };
  };
  assert.equal(p.maybePrepare({ cfg, dataDir, chatFn, sessionId: session.id, history: session.history, marker: null, boundary }), 'started');
  await waitFor(() => p.status(dataDir, session.id) === 'ready');
}

test('inline compaction: one extractor envelope, typed marker above preserved raw history, legacy digest retained verbatim', async () => {
  const dataDir = dir();
  const history = longHistory();
  history[2] = { role: 'user', content: 'USER RULE ' + 'u'.repeat(55_000) };
  const oldMarker = { digest: 'OLD PROSE DIGEST\nunchanged', coversUntil: 2, createdAt: 1 };
  const session: Session = { id: 's-inline', createdTs: 1, history, compactions: [oldMarker] };
  saveSession(dataDir, session);
  const cfg = loadConfig(dataDir);
  const beforeHistory = JSON.stringify(history);
  const beforeOld = JSON.stringify(oldMarker);
  const seen: { call?: Parameters<CompactorChatFn>[0]; envelope?: Envelope } = {};
  const p = new PreparedCompactor();
  const chatFn: CompactorChatFn = async (opts) => {
    seen.call = opts;
    seen.envelope = envelopeOf(opts);
    return { content: JSON.stringify({ add: [{ kind: 'decision', text: 'Verified typed decision.', sources: ['m:2'] }], transition: [] }), toolCalls: [], facts: FACTS };
  };
  const result = await p.compactNow({ cfg, dataDir, chatFn, session, boundary: 6 });
  assert.ok(seen.call && seen.envelope);
  const captured = seen.call;
  const envelope = seen.envelope;
  assert.equal(captured.model, cfg.model, 'null compactionModel falls back to the main model on a dedicated call');
  assert.equal(captured.temperature, 0);
  assert.deepEqual(captured.tools, []);
  assert.ok(envelope.current_state.revision === 0 && envelope.current_state.records.length === 0);
  assert.deepEqual(envelope.new_messages.map((m) => m.id), ['m:2', 'm:3', 'm:4', 'm:5'], 'only the new span enters the envelope');
  assert.equal(envelope.new_messages[0].role, 'user');
  assert.equal(envelope.new_messages[0].origin, 'user');
  assert.equal(envelope.new_messages[0].truncated, true, 'the 55k message is excerpted and flagged for the extractor');
  assert.equal(envelope.new_messages[1].origin, 'assistant');
  const marker = result.marker;
  assert.equal(marker.format, 'god-thread-v1');
  assert.equal(marker.revision, 1);
  assert.equal(marker.coversUntil, 6);
  assert.equal(marker.legacyDigest, oldMarker.digest);
  assert.equal(marker.compactorModel, cfg.model);
  assert.equal(marker.sourceHash, historyPrefixHash(history, 6));
  assert.equal(marker.state!.records[0].sources[0].hash, historyMessageHash(history[2]));
  assert.equal(marker.state!.records[0].sources[0].role, 'user');
  assert.ok(marker.digest.includes('[legacy digest]\nOLD PROSE DIGEST\nunchanged'), 'legacy prose is carried verbatim in its own section');
  assert.ok(marker.digest.includes('Verified typed decision.'));
  assert.equal(JSON.stringify(session.history), beforeHistory, 'stored history is byte-exact');
  assert.equal(JSON.stringify(session.compactions![0]), beforeOld, 'the old marker stays immutable in the sequence');
  assert.equal(session.compactions!.length, 2);
  assert.equal(loadSession(dataDir, 's-inline').compactions!.length, 2, 'the commit is saved through the session path');
  const renderedFromState = applyCompactionMarker(history, { ...marker, digest: 'TAMPERED CACHE' });
  assert.ok(renderedFromState[0].content.includes('Verified typed decision.') && renderedFromState[0].content.includes('OLD PROSE DIGEST'));
  assert.ok(!renderedFromState[0].content.includes('TAMPERED CACHE'), 'new builds render from typed state, not an editable cache');
});

test('inline failures: malformed, empty, truncated and provider-failed extraction never writes partial state', async () => {
  const dataDir = dir();
  const cfg = loadConfig(dataDir);
  const cases: { name: string; mode: 'malformed' | 'empty' | 'truncated' | 'provider'; pattern: RegExp }[] = [
    { name: 'malformed', mode: 'malformed', pattern: /./ },
    { name: 'empty', mode: 'empty', pattern: /./ },
    { name: 'truncated', mode: 'truncated', pattern: /truncated/i },
    { name: 'provider', mode: 'provider', pattern: /provider down/ },
  ];
  for (const item of cases) {
    const history = longHistory();
    history[2] = { role: 'user', content: 'SECRET-BODY ' + 'q'.repeat(30_000) };
    const oldMarker = { digest: 'KEEP LEGACY', coversUntil: 2, createdAt: 1 };
    const session: Session = { id: `s-fail-${item.name}`, createdTs: 1, history, compactions: [oldMarker] };
    saveSession(dataDir, session);
    const before = JSON.stringify(session);
    const chatFn: CompactorChatFn = async () => {
      if (item.mode === 'provider') throw new Error('provider down');
      const valid = JSON.stringify({ add: [{ kind: 'fact', text: 'Never committed.', sources: ['m:2'] }], transition: [] });
      return {
        content: item.mode === 'malformed' ? 'not-json' : item.mode === 'empty' ? '' : valid,
        toolCalls: [],
        facts: { ...FACTS, finishReason: item.mode === 'truncated' ? 'length' : 'stop' },
      };
    };
    await assert.rejects(() => new PreparedCompactor().compactNow({ cfg, dataDir, chatFn, session, boundary: 6 }), item.pattern);
    assert.equal(JSON.stringify(session), before, `${item.name}: session is byte-identical after the failure`);
    const records = new TrailStore(dataDir, cfg.trailRingSize).readAll().filter((r) => r.sessionId === session.id);
    assert.equal(records.length, 2, `${item.name}: started/finished standalone pair`);
    const finished = records.find((r) => r.state === 'finished')!;
    assert.equal(finished.outcome, 'error');
    assert.ok(finished.steps.some((s) => s.kind === 'turn-error'));
    if (item.mode === 'provider') assert.equal(finished.tokens, null, 'an unreported provider cost stays null, never invented');
    const trail = JSON.stringify(records);
    assert.ok(!trail.includes('SECRET-BODY') && !trail.includes('KEEP LEGACY') && !trail.includes('Never committed.'), `${item.name}: the trail holds no transcript, legacy digest or record text`);
  }
});

test('multi-chunk extraction: a failed later chunk discards every earlier accepted effect and leaves the previous overlay byte-identical', async () => {
  const dataDir = dir();
  const history = longHistory();
  const oldMarker = { digest: 'PREVIOUS OVERLAY', coversUntil: 2, createdAt: 1 };
  const session: Session = { id: 's-later-chunk-fail', createdTs: 1, history, compactions: [oldMarker] };
  saveSession(dataDir, session);
  const before = JSON.stringify(session);
  const cfg = loadConfig(dataDir);
  let call = 0;
  const chatFn: CompactorChatFn = async (opts) => {
    call++;
    const envelope = envelopeOf(opts);
    if (call === 1) {
      return { content: JSON.stringify({ add: [{ kind: 'decision', text: 'Accepted in chunk one but never committed.', sources: [envelope.new_messages[0].id] }], transition: [] }), toolCalls: [], facts: FACTS };
    }
    return { content: '{"add":[{"kind":"fact"}]', toolCalls: [], facts: FACTS };
  };
  await assert.rejects(() => new PreparedCompactor().compactNow({ cfg, dataDir, chatFn, session, boundary: 10 }), /./);
  assert.equal(call, 2, 'the second chunk ran and failed after the first succeeded');
  assert.equal(JSON.stringify(session), before, 'the old marker and history are byte-identical after the late failure');
  const trail = new TrailStore(dataDir, cfg.trailRingSize).readAll().filter((r) => r.sessionId === session.id);
  const finished = trail.find((r) => r.state === 'finished')!;
  assert.equal(finished.outcome, 'error');
  assert.equal(finished.steps.filter((s) => s.kind === 'assistant-turn').length, 2, 'both calls retain their cost facts in the failed trail record');
  assert.ok(!JSON.stringify(trail).includes('Accepted in chunk one'), 'the rejected record text never enters the trail');
});

test('fencing: no-shrink candidates are rejected and a later compaction wins over an older finishing candidate', async () => {
  const dataDir = dir();
  const cfg = loadConfig(dataDir);
  const tiny: Session = { id: 's-no-shrink', createdTs: 1, history: [
    { role: 'user', content: 'hi' }, { role: 'assistant', content: 'yo' },
    { role: 'user', content: 'next' }, { role: 'assistant', content: 'answer' },
  ] };
  saveSession(dataDir, tiny);
  const noOp: CompactorChatFn = async () => ({ content: '{"add":[],"transition":[]}', toolCalls: [], facts: FACTS });
  const p = new PreparedCompactor();
  await assert.rejects(() => p.compactNow({ cfg, dataDir, chatFn: noOp, session: tiny, boundary: 2 }), /does not reduce/);
  assert.equal(tiny.compactions, undefined);
  assert.equal(JSON.stringify(tiny.history), JSON.stringify([{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'yo' }, { role: 'user', content: 'next' }, { role: 'assistant', content: 'answer' }]));

  const history = longHistory();
  const live: Session = { id: 's-wins', createdTs: 1, history };
  saveSession(dataDir, live);
  let finishOld!: (value: CallResult) => void;
  const oldPending = new Promise<CallResult>((resolve) => { finishOld = resolve; });
  const oldChatFn: CompactorChatFn = async () => oldPending;
  assert.equal(p.maybePrepare({ cfg, dataDir, chatFn: oldChatFn, sessionId: live.id, history, marker: null, boundary: 6 }), 'started');
  assert.equal(p.status(dataDir, live.id), 'pending');
  const newerChatFn: CompactorChatFn = async (opts) => {
    const envelope = envelopeOf(opts);
    return { content: JSON.stringify({ add: [{ kind: 'decision', text: 'Newer compaction wins.', sources: [envelope.new_messages[0].id] }], transition: [] }), toolCalls: [], facts: FACTS };
  };
  const newer = await p.compactNow({ cfg, dataDir, chatFn: newerChatFn, session: live, boundary: 6 });
  assert.equal(newer.marker.state!.records[0].text, 'Newer compaction wins.');
  assert.equal(p.status(dataDir, live.id), 'none', 'the inline commit cancels the old candidate slot');
  finishOld({ content: JSON.stringify({ add: [{ kind: 'decision', text: 'Stale candidate.', sources: ['m:2'] }], transition: [] }), toolCalls: [], facts: FACTS });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(p.status(dataDir, live.id), 'none', 'the older promise cannot claim the slot after a newer commit');
  assert.equal(loadSession(dataDir, live.id).compactions!.length, 1);
  assert.equal(loadSession(dataDir, live.id).compactions![0].state!.records[0].text, 'Newer compaction wins.');
  assert.equal(await p.commitReady({ dataDir, session: live }), null);
});

test('fencing: stale overlay, changed covered history and changed sources are discarded without touching state', async () => {
  const dataDir = dir();
  const cfg = loadConfig(dataDir);
  {
    const session: Session = { id: 's-stale-overlay', createdTs: 1, history: longHistory() };
    saveSession(dataDir, session);
    const p = new PreparedCompactor();
    await prepareReady(p, cfg, dataDir, session, 6);
    const beforeHistory = JSON.stringify(session.history);
    session.compactions = [{ digest: 'newer overlay', coversUntil: 1, createdAt: 2 }];
    const out = await p.commitReady({ dataDir, session });
    assert.ok(out && !out.committed && /overlay revision changed/.test(out.reason ?? ''));
    assert.equal(session.compactions.length, 1);
    assert.equal(session.compactions[0].digest, 'newer overlay');
    assert.equal(JSON.stringify(session.history), beforeHistory);
  }
  {
    const session: Session = { id: 's-stale-prefix', createdTs: 1, history: longHistory() };
    saveSession(dataDir, session);
    const p = new PreparedCompactor();
    await prepareReady(p, cfg, dataDir, session, 6);
    session.history[2].content += ' tampered';
    const out = await p.commitReady({ dataDir, session });
    assert.ok(out && !out.committed && /covered history changed/.test(out.reason ?? ''));
    assert.equal(session.compactions, undefined);
    assert.ok(session.history[2].content.endsWith('tampered'));
  }
});

test('fencing: appended tail survives, a ready candidate cannot cross sessions, and a restart cannot commit a lost in-memory candidate', async () => {
  const dataDir = dir();
  const cfg = loadConfig(dataDir);
  const session: Session = { id: 's-tail', createdTs: 1, history: longHistory() };
  saveSession(dataDir, session);
  const other: Session = { id: 's-other', createdTs: 1, history: longHistory() };
  saveSession(dataDir, other);
  const p = new PreparedCompactor();
  await prepareReady(p, cfg, dataDir, session, 6, 'Tail-safe fact.');
  assert.equal(await p.commitReady({ dataDir, session: other }), null, 'another session id has no candidate slot');
  assert.equal(other.compactions, undefined);
  session.history.push({ role: 'user', content: 'appended after preparation' });
  const out = await p.commitReady({ dataDir, session });
  assert.ok(out && out.committed);
  assert.equal(session.history.at(-1)?.content, 'appended after preparation');
  assert.equal(loadSession(dataDir, 's-tail').compactions!.length, 1);

  const restartedSource: Session = { id: 's-restart', createdTs: 1, history: longHistory() };
  saveSession(dataDir, restartedSource);
  const before = new PreparedCompactor();
  await prepareReady(before, cfg, dataDir, restartedSource, 6, 'Never published.');
  const after = new PreparedCompactor();
  assert.equal(after.status(dataDir, restartedSource.id), 'none');
  assert.equal(await after.commitReady({ dataDir, session: restartedSource }), null);
  assert.equal(restartedSource.compactions, undefined, 'an in-memory candidate is intentionally lost on restart');
  assert.ok((await before.commitReady({ dataDir, session: restartedSource }))?.committed);
  assert.equal(applyCompactionMarker(loadSession(dataDir, 's-restart').history, loadSession(dataDir, 's-restart').compactions![0])[0].content.includes('Never published.'), true, 'a committed typed marker materializes after a reload');
});

test('fencing: a failed session save rolls the marker back on both automatic and inline commits', async () => {
  const cfg = loadConfig(dir());
  const noSessionsDir = dir();
  fs.writeFileSync(path.join(noSessionsDir, 'sessions'), 'not a directory'); // fileFor/save fails here
  const automatic: Session = { id: 's-save-fail-auto', createdTs: 1, history: longHistory() };
  const p = new PreparedCompactor();
  await prepareReady(p, cfg, noSessionsDir, automatic, 6);
  const autoOut = await p.commitReady({ dataDir: noSessionsDir, session: automatic });
  assert.ok(autoOut && !autoOut.committed && /commit save failed/.test(autoOut.reason ?? ''));
  assert.equal(automatic.compactions, undefined, 'automatic rollback removes the in-memory marker');

  const inline: Session = { id: 's-save-fail-inline', createdTs: 1, history: longHistory() };
  const chatFn: CompactorChatFn = async (opts) => {
    const envelope = envelopeOf(opts);
    return { content: JSON.stringify({ add: [{ kind: 'fact', text: 'Unsaved.', sources: [envelope.new_messages[0].id] }], transition: [] }), toolCalls: [], facts: FACTS };
  };
  await assert.rejects(() => p.compactNow({ cfg, dataDir: noSessionsDir, chatFn, session: inline, boundary: 6 }), /EEXIST|not a directory|file already exists/i);
  assert.equal(inline.compactions, undefined, 'inline rollback removes the in-memory marker');
});

test('automatic discard is recorded on the compact turn and the main turn continues without a marker', async () => {
  const dataDir = dir();
  const history = longHistory();
  const session: Session = { id: 's-auto-discard', createdTs: 1, history };
  saveSession(dataDir, session);
  const cfg = loadConfig(dataDir);
  const est = wireTokens([...history, { role: 'user', content: 'go' }], fixedPromptEstimate(cfg.model));
  cfg.contextWindow = Math.floor(est / 0.78);
  const chatFn: StreamChatFn = async (opts): Promise<CallResult> => {
    if (Array.isArray(opts.tools) && opts.tools.length === 0) {
      const hasFirst = envelopeOf(opts as Parameters<CompactorChatFn>[0]).new_messages.some((m) => m.id === 'm:1');
      return { content: JSON.stringify({ add: hasFirst ? [{ kind: 'decision', text: 'Should discard.', sources: ['m:1'] }] : [], transition: [] }), toolCalls: [], facts: FACTS };
    }
    return { content: 'done', toolCalls: [], facts: { ...FACTS, promptTokens: null, cachedTokens: null } };
  };
  await runTurn({ cfg, dataDir, chatFn }, { sessionId: 's-auto-discard', userText: 'go', emit: () => {} });
  await waitStatus(dataDir, 's-auto-discard', 'ready');
  const changed = loadSession(dataDir, 's-auto-discard');
  changed.history[1].content += ' changed under the candidate';
  saveSession(dataDir, changed);
  const turned = await runTurn({ cfg, dataDir, chatFn }, { sessionId: 's-auto-discard', userText: 'more ' + 'z'.repeat(200_000), emit: () => {} });
  assert.equal(turned.outcome, 'answered');
  const stored = loadSession(dataDir, 's-auto-discard');
  assert.equal(stored.compactions, undefined, 'the stale candidate did not publish');
  assert.ok(stored.history[1].content.endsWith('changed under the candidate'));
  const trail = new TrailStore(dataDir, cfg.trailRingSize).readAll();
  const compactTurns = trail.filter((r) => r.turnId.startsWith('t-') && r.state === 'finished');
  assert.ok(compactTurns.some((r) => r.steps.some((s) => s.kind === 'hook' && s.hook === 'discard' && s.status === 'ok' && /covered history changed/.test(s.note ?? ''))), 'the compact turn records the rejection reason');
});



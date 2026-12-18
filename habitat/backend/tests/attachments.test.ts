// Fidelity Pass Step 3 — attachments: the record on the user entry, the
// transient announcement, and the trail note.
import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runTurn } from '../src/engine';
import { loadSession } from '../src/sessions';
import { TrailStore } from '../src/trail';
import { CONFIG_DEFAULTS } from '../src/config';
import { CallResult } from '../src/provider';

const facts = { ttftMs: 10, generationMs: 5, promptTokens: 50, cachedTokens: 0, completionTokens: 7, providerHost: 'test', httpStatus: 200 };

test('a turn with attachments records them and announces them in transient context', async () => {
  const l1 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-l1-'));
  const l2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-l2-'));
  let seen: { role: string; content: string }[] = [];
  const chatFn = (async (opts: { messages: { role: string; content: string }[]; onDelta?: (t: string) => void }) => {
    seen = opts.messages;
    opts.onDelta?.('ok');
    return { content: 'ok', facts, toolCalls: [] } as CallResult;
  }) as never;
  const result = await runTurn(
    { cfg: { ...CONFIG_DEFAULTS }, l1Dir: l1, l2Dir: l2, chatFn },
    { userText: 'read this', attachments: [{ name: 'notes.txt', path: 'uploads/abc-notes.txt', size: 42 }], emit: () => {} },
  );
  const session = loadSession(l2, result.sessionId);
  const userEntry = session.history.find((m) => m.role === 'user');
  assert.deepEqual(userEntry?.attachments, [{ name: 'notes.txt', path: 'uploads/abc-notes.txt', size: 42 }]);
  const note = seen.find((m) => m.role === 'system' && m.content.startsWith('[attachments]'));
  assert.ok(note, 'the transient context carries the attachments note');
  assert.match(note!.content, /notes\.txt at uploads\/abc-notes\.txt/);
  const trail = new TrailStore(l2, 500).readAll().filter((r) => r.turnId === result.turnId && r.state === 'finished');
  const step = trail[0].steps.find((s) => s.kind === 'hook' && s.hook === 'attachments');
  assert.ok(step, 'trail notes the attachments');
  assert.equal(step!.note, 'notes.txt');
});

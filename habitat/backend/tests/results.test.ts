// Global tool-result cap + spillover to L1 (0.89.0): a result longer than
// maxToolResultChars is stored as a 20k preview + pointer and the full text
// is spilled to L1/workspaces/spill/. file_read's offset/limit reads a spill
// file in line slices. Small results and gated denials stay untouched.
import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runTurn } from '../src/engine';
import { loadSession } from '../src/sessions';
import { TrailStore } from '../src/trail';
import { CONFIG_DEFAULTS } from '../src/config';
import { GateBroker } from '../src/gate';
import { CallResult } from '../src/provider';
import { toolByName } from '../src/tools';

const facts = { ttftMs: 10, generationMs: 5, promptTokens: 50, cachedTokens: 0, completionTokens: 7, providerHost: 'test', httpStatus: 200 };

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-res-'));
}

function toolBatch(calls: { id: string; name: string; args: Record<string, unknown> }[]) {
  let call = 0;
  return (async () => {
    call += 1;
    if (call === 1) {
      return { content: '', facts, toolCalls: calls.map((c) => ({ id: c.id, name: c.name, arguments: JSON.stringify(c.args) })) } as CallResult;
    }
    return { content: 'done', facts, toolCalls: [] } as CallResult;
  }) as never;
}

test('an oversized result becomes a 20k preview + pointer and the full text spills to L1/workspaces/spill/', async () => {
  const dir = tmpDir();
  const big = Array.from({ length: 800 }, (_, i) => `line ${String(i + 1).padStart(4, '0')} ${'x'.repeat(95)}`).join('\n'); // ~80k chars
  fs.writeFileSync(path.join(dir, 'big.txt'), big);
  const result = await runTurn(
    { cfg: { ...CONFIG_DEFAULTS }, dataDir: dir, chatFn: toolBatch([{ id: 'r1', name: 'file_read', args: { path: 'big.txt' } }]) },
    { userText: 'read the big one', emit: () => {} },
  );
  assert.equal(result.outcome, 'answered');
  const session = loadSession(dir, result.sessionId);
  const toolMsg = session.history.find((m) => m.role === 'tool');
  assert.ok(toolMsg);
  assert.ok(toolMsg.content.startsWith(big.slice(0, 20_000)), 'stored message opens with the 20k preview');
  assert.ok(toolMsg.content.length < CONFIG_DEFAULTS.maxToolResultChars + 1_000, 'stored message stays near the preview, far under the cap');
  assert.match(toolMsg.content, /\[…\] tool result truncated: \d+ more chars — full output saved to L1\/workspaces\/spill\//);
  assert.match(toolMsg.content, /\(read it with file_read\)/);
  // spill file exists with the full bytes
  const spillDir = path.join(dir, 'workspaces', 'spill');
  const spillFiles = fs.readdirSync(spillDir);
  assert.equal(spillFiles.length, 1);
  assert.match(spillFiles[0], /^.+\.txt$/);
  assert.equal(fs.readFileSync(path.join(spillDir, spillFiles[0]), 'utf8'), big);
  // trail note
  const finished = new TrailStore(dir, 500).readAll().find((r) => r.state === 'finished');
  assert.ok(finished);
  const spillSteps = finished.steps.filter((s) => s.kind === 'hook' && s.module === 'core/results' && s.hook === 'spill');
  assert.equal(spillSteps.length, 1);
  assert.equal(spillSteps[0].status, 'ok');
});

test('a small result is stored untouched and nothing spills', async () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'small.txt'), 'alpha');
  const result = await runTurn(
    { cfg: { ...CONFIG_DEFAULTS }, dataDir: dir, chatFn: toolBatch([{ id: 'r1', name: 'file_read', args: { path: 'small.txt' } }]) },
    { userText: 'read the small one', emit: () => {} },
  );
  const session = loadSession(dir, result.sessionId);
  const toolMsg = session.history.find((m) => m.role === 'tool');
  assert.equal(toolMsg?.content, 'alpha');
  assert.equal(fs.existsSync(path.join(dir, 'workspaces', 'spill')), false);
  const finished = new TrailStore(dir, 500).readAll().find((r) => r.state === 'finished');
  assert.equal(finished?.steps.filter((s) => s.module === 'core/results').length, 0);
});

test('a gated denial text is untouched by the cap', async () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'victim.txt'), 'x');
  const gate = new GateBroker();
  const turn = runTurn(
    { cfg: { ...CONFIG_DEFAULTS }, dataDir: dir, gate, chatFn: toolBatch([{ id: 'd1', name: 'file_delete', args: { path: 'victim.txt' } }]) },
    { userText: 'delete?', emit: () => {} },
  );
  for (let i = 0; i < 200 && gate.list().length === 0; i++) await new Promise((r) => setTimeout(r, 10));
  gate.decide(gate.list()[0].callId, false);
  const result = await turn;
  const session = loadSession(dir, result.sessionId);
  const toolMsg = session.history.find((m) => m.role === 'tool');
  assert.equal(toolMsg?.content, 'The admin did not approve this file_delete call, so it did not run.');
  assert.equal(fs.existsSync(path.join(dir, 'workspaces', 'spill')), false);
});

test('file_read offset/limit returns the right slice and names the range', async () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'lines.txt'), Array.from({ length: 10 }, (_, i) => `L${i + 1}`).join('\n'));
  const fileRead = toolByName('file_read');
  assert.ok(fileRead);
  const out = await fileRead.execute({ path: 'lines.txt', offset: 3, limit: 4 }, { dataDir: dir });
  assert.equal(out, 'L3\nL4\nL5\nL6\n[lines 3–6 of 10]');
  // no offset/limit = the whole file, exactly as before
  assert.equal(await fileRead.execute({ path: 'lines.txt' }, { dataDir: dir }), Array.from({ length: 10 }, (_, i) => `L${i + 1}`).join('\n'));
  // a slice from the top to the end
  assert.equal(await fileRead.execute({ path: 'lines.txt', offset: 9 }, { dataDir: dir }), 'L9\nL10\n[lines 9–10 of 10]');
});

test('a spill file over the 200k file_read cap is readable in slices via offset/limit', async () => {
  const dir = tmpDir();
  // 250k chars in 250 lines of ~1000 chars: file_read's own cap returns the
  // first 200k, so the spill is ~200k; offset/limit reads past that cap.
  const lines = Array.from({ length: 250 }, (_, i) => `L${String(i + 1).padStart(3, '0')} ${'y'.repeat(995)}`);
  fs.writeFileSync(path.join(dir, 'huge.txt'), lines.join('\n'));
  const result = await runTurn(
    { cfg: { ...CONFIG_DEFAULTS }, dataDir: dir, chatFn: toolBatch([{ id: 'r1', name: 'file_read', args: { path: 'huge.txt' } }]) },
    { userText: 'read the huge one', emit: () => {} },
  );
  const session = loadSession(dir, result.sessionId);
  const toolMsg = session.history.find((m) => m.role === 'tool');
  assert.match(String(toolMsg?.content), /L1\/workspaces\/spill\//);
  const name = /L1\/workspaces\/spill\/([^\s]+)/.exec(String(toolMsg?.content))?.[1];
  assert.ok(name);
  const spillPath = path.join(dir, 'workspaces', 'spill', name);
  assert.equal(fs.statSync(spillPath).size > 60_000, true);
  const fileRead = toolByName('file_read');
  // offset/limit on the ORIGINAL reads past the 200k default cap
  const tail = await fileRead!.execute({ path: 'huge.txt', offset: 249, limit: 2 }, { dataDir: dir });
  assert.ok(String(tail).startsWith(lines[248]));
  assert.match(String(tail), /\[lines 249–250 of 250\]$/);
  // and the spill file itself is sliceable to its last line
  const spillLines = fs.readFileSync(spillPath, 'utf8').split('\n');
  const last = await fileRead!.execute({ path: `workspaces/spill/${name}`, offset: spillLines.length, limit: 1 }, { dataDir: dir });
  assert.ok(String(last).startsWith(spillLines[spillLines.length - 1]));
  assert.match(String(last), new RegExp(`\\[lines ${spillLines.length}–${spillLines.length} of ${spillLines.length}\\]$`));
});

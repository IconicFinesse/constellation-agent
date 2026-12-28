import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { setupPassword, issueToken, verifyToken } from '../src/auth';
import { toolByName } from '../src/tools';

// 0.84.0 screenshots: the short-TTL capture token and the tool's
// contract with the runner (stubbed here; the real capture is the
// acceptance probe's leg).

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

function habitatDir(withAuth = true): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-shots-'));
  if (withAuth) setupPassword(dir, 'battery-pw');
  return dir;
}

function stubRunner(handler: (body: Record<string, unknown>) => { status: number; json: unknown }): Promise<{ url: string; calls: Record<string, unknown>[]; close: () => void }> {
  const calls: Record<string, unknown>[] = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      calls.push(parsed);
      const out = handler(parsed);
      res.writeHead(out.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(out.json));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({ url: `http://127.0.0.1:${addr.port}`, calls, close: () => server.close() });
    });
  });
}

test('capture tokens: a short TTL verifies, an expired one does not', () => {
  const dir = habitatDir();
  const fresh = issueToken(dir, 5 * 60_000);
  assert.ok(fresh && verifyToken(dir, fresh));
  const stale = issueToken(dir, -1000);
  assert.ok(stale && !verifyToken(dir, stale), 'an already-expired token must not verify');
  const normal = issueToken(dir);
  assert.ok(normal && verifyToken(dir, normal), 'the default sign-in token still works');
});

test('screenshot: saves the PNG under screenshots/ and marks it for the model', async () => {
  const dir = habitatDir();
  const stub = await stubRunner(() => ({ status: 200, json: { ok: true, pngBase64: PNG.toString('base64'), composed: true, title: 'Constellation' } }));
  try {
    const tool = toolByName('screenshot')!;
    const out = await tool.execute({ route: '#/m/_core/spaces' }, { dataDir: dir, runnerUrl: stub.url, vision: true });
    assert.ok(typeof out === 'object', JSON.stringify(out));
    const result = out as { text: string; image?: { path: string; mime: string } };
    assert.equal(result.image?.mime, 'image/png');
    assert.ok(result.image!.path.startsWith('screenshots/'), result.image!.path);
    const saved = fs.readFileSync(path.join(dir, result.image!.path));
    assert.ok(saved.equals(PNG), 'the saved file is the runner\'s PNG');
    assert.ok(result.text.includes('accompanies this result'), result.text);
    const sent = stub.calls[0];
    assert.ok(String(sent.url).startsWith('http://ca2:3220/#/'), String(sent.url));
    assert.ok(typeof sent.token === 'string' && verifyToken(dir, sent.token as string), 'the runner received a live capture token');
  } finally { stub.close(); }
});

test('screenshot: an uncomposed capture warns instead of posing as the app', async () => {
  const dir = habitatDir();
  const stub = await stubRunner(() => ({ status: 200, json: { ok: true, pngBase64: PNG.toString('base64'), composed: false } }));
  try {
    const tool = toolByName('screenshot')!;
    const out = await tool.execute({}, { dataDir: dir, runnerUrl: stub.url, vision: false });
    const result = out as { text: string };
    assert.ok(result.text.includes('did not compose'), result.text);
    assert.ok(result.text.includes('Vision is off'), result.text);
  } finally { stub.close(); }
});

test('screenshot: refuses non-routes and surfaces runner errors by message', async () => {
  const dir = habitatDir();
  const stub = await stubRunner(() => ({ status: 503, json: { ok: false, code: 'runner-error', message: 'browser container create failed', retryable: false } }));
  try {
    const tool = toolByName('screenshot')!;
    const bad = await tool.execute({ route: 'https://example.com' }, { dataDir: dir, runnerUrl: stub.url, vision: true });
    assert.ok(String(bad).includes('not a window route'), String(bad));
    assert.equal(stub.calls.length, 0, 'a refused route never reaches the runner');
    const failed = await tool.execute({ route: '#/' }, { dataDir: dir, runnerUrl: stub.url, vision: true });
    assert.ok(String(failed).includes('browser container create failed'), String(failed));
  } finally { stub.close(); }
  const noAuth = await toolByName('screenshot')!.execute({ route: '#/' }, { dataDir: habitatDir(false), runnerUrl: stub.url, vision: true });
  assert.ok(String(noAuth).includes('no sign-in configured'), String(noAuth));
});

import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createServer } from '../src/server';

// 0.85.0: GET /api/image/<path> serves layered images to the chat
// behind the login (the browser's <img> rides the cookie).

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 5, 6, 7]);

async function boot(): Promise<{ base: string; cookie: string; dir: string; close: () => void }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-img-'));
  fs.mkdirSync(path.join(dir, 'screenshots'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'screenshots', 'shot.png'), PNG);
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'not an image');
  const server = createServer(dir);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}`;
  const setup = await fetch(`${base}/api/auth/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'battery-pw' }) });
  const cookie = setup.headers.get('set-cookie') ?? '';
  assert.ok(cookie.startsWith('ca2='), 'setup issues the login cookie');
  return { base, cookie, dir, close: () => server.close() };
}

test('the image route serves a layered PNG to the cookie, and only to it', async () => {
  const { base, cookie, close } = await boot();
  try {
    const anon = await fetch(`${base}/api/image/screenshots/shot.png`);
    assert.equal(anon.status, 401, 'no login, no image');
    const res = await fetch(`${base}/api/image/screenshots/shot.png`, { headers: { Cookie: cookie } });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/png');
    const body = Buffer.from(await res.arrayBuffer());
    assert.ok(body.equals(PNG), 'the bytes are the file\'s bytes');
  } finally { close(); }
});

test('the image route refuses non-images, misses, and escapes', async () => {
  const { base, cookie, close } = await boot();
  try {
    const txt = await fetch(`${base}/api/image/notes.txt`, { headers: { Cookie: cookie } });
    assert.equal(txt.status, 400, 'a text file is not an image');
    const missing = await fetch(`${base}/api/image/screenshots/nope.png`, { headers: { Cookie: cookie } });
    assert.equal(missing.status, 404);
    const escape = await fetch(`${base}/api/image/screenshots%2F..%2F..%2Fsecret.png`, { headers: { Cookie: cookie } });
    assert.equal(escape.status, 404, 'a path escape finds nothing');
  } finally { close(); }
});

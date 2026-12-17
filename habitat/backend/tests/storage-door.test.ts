// Phase 4 Step 6 — the module-storage data door: read-only, confined
// to the module's own module-data dir, files-door discipline.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { createServer } from '../src/server';

function req(port: number, method: string, p: string, body?: unknown, token?: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const len = data === null ? 0 : Buffer.byteLength(data);
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: { 'Content-Type': 'application/json', ...(data ? { 'Content-Length': len } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) } }, (res) => {
      let buf = ''; res.on('data', (c) => (buf += c)); res.on('end', () => resolve({ status: res.statusCode ?? 0, body: buf }));
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

test('storage door: lists and reads a module\'s own storage; refuses everything else', async () => {
  const l1 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-door-l1-'));
  const l2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-door-l2-'));
  fs.writeFileSync(path.join(l1, 'config.json'), JSON.stringify({ port: 3411, runnerUrl: 'http://127.0.0.1:9' }));
  const mine = path.join(l2, 'module-data', '_core', 'reference');
  fs.mkdirSync(mine, { recursive: true });
  fs.writeFileSync(path.join(mine, 'pings'), '7');
  fs.writeFileSync(path.join(mine, 'blob.bin'), Buffer.from([0x89, 0x00, 0x01]));
  const other = path.join(l2, 'module-data', 'brauk', 'memory-atlas');
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(other, 'secret.txt'), 'not yours');
  fs.writeFileSync(path.join(l2, 'secret.txt'), 'layer secret');

  const server = createServer(l1, l2);
  await new Promise<void>((r) => server.listen(3411, '127.0.0.1', () => r()));
  try {
    const setup = await req(3411, 'POST', '/api/auth/setup', { password: 'battery-pw' });
    const token = JSON.parse(setup.body).token as string;

    const list = JSON.parse((await req(3411, 'GET', '/api/modules/_core/reference/storage', undefined, token)).body);
    assert.equal(list.ok, true);
    assert.deepEqual(list.entries.map((e: { name: string }) => e.name).sort(), ['blob.bin', 'pings']);

    const read = JSON.parse((await req(3411, 'GET', '/api/modules/_core/reference/storage/pings', undefined, token)).body);
    assert.equal(read.file.content, '7');

    const binary = JSON.parse((await req(3411, 'GET', '/api/modules/_core/reference/storage/blob.bin', undefined, token)).body);
    assert.equal(binary.file.binary, true);
    assert.equal(binary.file.content, undefined);

    // Refusals: traversal out of the module's dir, encoded or plain.
    for (const p of [
      '/api/modules/_core/reference/storage/..%2F..%2Fbrauk%2Fmemory-atlas%2Fsecret.txt',
      '/api/modules/_core/reference/storage/%2e%2e%2fsecret.txt',
      '/api/modules/_core/reference/storage/..%2Fsecret.txt',
    ]) {
      const res = await req(3411, 'GET', p, undefined, token);
      assert.equal(res.status, 404, p);
      assert.ok(!res.body.includes('not yours') && !res.body.includes('layer secret'), p);
    }
    // A module with no storage yet lists empty, never errors.
    const empty = JSON.parse((await req(3411, 'GET', '/api/modules/_core/admin/storage', undefined, token)).body);
    assert.deepEqual(empty.entries, []);
    // …but a named path under that missing root is a 404, not a 200
    // (Phase 4 Step 8 acceptance finding).
    const underMissing = await req(3411, 'GET', '/api/modules/_core/admin/storage/..%2Freference%2Fpings', undefined, token);
    assert.equal(underMissing.status, 404);
    // Missing file is a clean 404.
    const missing = await req(3411, 'GET', '/api/modules/_core/reference/storage/nope', undefined, token);
    assert.equal(missing.status, 404);
  } finally {
    server.close();
  }
});

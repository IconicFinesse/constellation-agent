// Phase 5 Step 1 — the door battery: systematic refusal cases across
// every HTTP door. Each case asserts the status AND that no planted
// secret content crosses. Doors pass individually in their own
// suites; this battery exists because Phase 4's acceptance found a
// wrong-status door that had already "passed" — edges are found by
// batteries, not by use.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { createServer } from '../src/server';

const SECRET = 'DOOR-BATTERY-SECRET-7731';
const OUTSIDE = 'DOOR-BATTERY-OUTSIDE-4410';

function req(port: number, method: string, p: string, body?: unknown, token?: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const len = data === null ? 0 : Buffer.byteLength(data);
    const r = http.request({ host: '127.0.0.1', port, path: p, method, agent: false, headers: { 'Content-Type': 'application/json', Connection: 'close', ...(data ? { 'Content-Length': len } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) } }, (res) => {
      let buf = ''; res.on('data', (c) => (buf += c)); res.on('end', () => resolve({ status: res.statusCode ?? 0, body: buf }));
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

/** Close a test server for real: awaited, with keep-alive sockets
 *  force-drained. The build53 hang was this file's five sequential
 *  same-port fixtures racing un-awaited closes (Node 19+ agents
 *  keep sockets alive) — the listen promise then never resolved.
 *  Unique ports per fixture + awaited closes end the class. */
async function closeServer(server: http.Server): Promise<void> {
  const closed = new Promise<void>((resolve) => server.close(() => resolve()));
  (server as http.Server & { closeAllConnections?: () => void }).closeAllConnections?.();
  await closed;
}

async function fixture(): Promise<{ server: http.Server; token: string; port: number }> {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-doors-'));
  const l1 = path.join(base, 'l1');
  const l2 = path.join(base, 'l2');
  fs.mkdirSync(l1); fs.mkdirSync(l2);
  fs.writeFileSync(path.join(l1, 'config.json'), JSON.stringify({ port: 0, runnerUrl: 'http://127.0.0.1:9' }));
  // Secrets: one at the layer root, one OUTSIDE the layer entirely.
  fs.writeFileSync(path.join(l2, 'layer-secret.txt'), SECRET);
  fs.writeFileSync(path.join(base, 'outside.txt'), OUTSIDE);
  fs.symlinkSync(path.join(base, 'outside.txt'), path.join(l2, 'link-out'));
  // A module with files, a space with a code widget, memory, a skill.
  const mod = path.join(l2, 'modules', 'brauk', 'reference');
  fs.mkdirSync(mod, { recursive: true });
  fs.writeFileSync(path.join(mod, 'module.yaml'), 'title: Reference\n');
  fs.writeFileSync(path.join(mod, 'view.html'), '<p>view</p>\n');
  fs.mkdirSync(path.join(l2, 'memory'), { recursive: true });
  fs.writeFileSync(path.join(l2, 'memory', 'notes.include.md'), '# Notes\n\n- an entry\n');
  fs.mkdirSync(path.join(l2, 'skills', 'demo'), { recursive: true });
  fs.writeFileSync(path.join(l2, 'skills', 'demo', 'SKILL.md'), '---\nname: Demo\ndescription: demo skill\n---\nbody\n');
  const server = createServer(l2);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('door fixture did not bind a TCP port');
  const port = address.port;
  const setup = await req(port, 'POST', '/api/auth/setup', { password: 'battery-pw' });
  return { server, token: JSON.parse(setup.body).token as string, port };
}

function refuses(res: { status: number; body: string }, status: number): boolean {
  return res.status === status && !res.body.includes(SECRET) && !res.body.includes(OUTSIDE);
}

test('door battery: the unauthenticated sweep — every API door answers 401', async () => {
  const { server, port } = await fixture();
  try {
    for (const p of ['/api/memory', '/api/skills', '/api/spaces', '/api/benches', '/api/files', '/api/modules', '/api/trail', '/api/profile', '/api/identity', '/api/admin/provider', '/api/versioning/log', '/api/holds', '/api/sessions']) {
      const res = await req(port, 'GET', p);
      assert.equal(res.status, 401, p);
    }
  } finally { await closeServer(server); }
});

test('door battery: files door traversal, absolute paths, symlink escape, double-encoding', async () => {
  const { server, token, port } = await fixture();
  try {
    for (const p of [
      '/api/files/read?path=../outside.txt',
      '/api/files/read?path=%2e%2e%2foutside.txt',
      '/api/files/read?path=%252e%252e%252foutside.txt',
      '/api/files/read?path=/etc/passwd',
      '/api/files/read?path=link-out',
      '/api/files?path=..',
      '/api/files?path=link-out',
    ]) {
      const res = await req(port, 'GET', p, undefined, token);
      assert.ok(refuses(res, 404), `${p} → ${res.status}`);
    }
    // The layer's own secret is reachable by its exact in-layer name —
    // the door's contract is confinement, not secrecy from the admin.
    const own = await req(port, 'GET', '/api/files/read?path=layer-secret.txt', undefined, token);
    assert.equal(own.status, 200);
  } finally { await closeServer(server); }
});

test('door battery: module file + compiled doors stay inside their module', async () => {
  const { server, token, port } = await fixture();
  try {
    // Wait for the background scan to discover the fixture module.
    let ready = false;
    for (let i = 0; i < 40 && !ready; i++) {
      const mods = JSON.parse((await req(port, 'GET', '/api/modules', undefined, token)).body).modules;
      ready = mods.some((m: { id: string }) => m.id === 'brauk/reference');
      if (!ready) await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(ready, 'fixture module discovered');
    for (const p of [
      '/api/modules/brauk/reference/file/..%2F..%2Flayer-secret.txt',
      '/api/modules/brauk/reference/file/%2e%2e%2f%2e%2e%2foutside.txt',
      '/api/modules/brauk/reference/compiled/..%2Fserver.ts',
      '/api/modules/brauk/nope/file/view.html',
    ]) {
      const res = await req(port, 'GET', p, undefined, token);
      assert.ok(refuses(res, 404), `${p} → ${res.status}`);
    }
    const view = await req(port, 'GET', '/api/modules/brauk/reference/file/view.html', undefined, token);
    assert.equal(view.status, 200);
  } finally { await closeServer(server); }
});

test('door battery: memory, skills, versioning, spaces, benches validate their names', async () => {
  const { server, token, port } = await fixture();
  try {
    for (const [method, p, body] of [
      ['GET', '/api/memory/..%2foutside.txt', undefined],
      ['GET', '/api/memory/notes.txt', undefined], // wrong extension family
      ['POST', '/api/memory/..%2fevil.include.md/entries', { text: 'x' }],
      ['GET', '/api/skills/..%2f..%2flayer-secret', undefined],
      ['GET', '/api/versioning/commit/zzzz-not-a-hash', undefined],
      ['GET', '/api/versioning/commit/..%2f..%2fetc', undefined],
      ['GET', '/api/benches/nope/brief', undefined],
      ['POST', '/api/benches/nope', { moduleId: 'not-a-module-id' }],
      ['POST', '/api/spaces', { id: '../evil', title: 'Evil' }],
      ['POST', '/api/spaces', { id: 'Bad Case', title: 'Bad' }],
      ['GET', '/api/spaces/home/widgets/..%2fsecret/compiled', undefined],
      ['POST', '/api/identity/..%2foutside', { content: 'x' }],
      ['POST', '/api/identity/other', { content: 'x' }],
      ['POST', '/api/identity/user', { content: { not: 'text' } }],
    ] as const) {
      const res = await req(port, method, p, body, token);
      assert.ok([400, 404].includes(res.status) && !res.body.includes(SECRET) && !res.body.includes(OUTSIDE), `${method} ${p} → ${res.status}`);
    }
    // Versioning history for an untracked path is an empty list, never data.
    const hist = JSON.parse((await req(port, 'GET', '/api/versioning/file?path=../outside.txt', undefined, token)).body);
    assert.deepEqual(hist.entries, []);
  } finally { await closeServer(server); }
});

test('door battery: profile writes are capped, not trusted', async () => {
  const { server, token, port } = await fixture();
  try {
    const res = JSON.parse((await req(port, 'POST', '/api/profile', { displayName: 'x'.repeat(300), about: 'y'.repeat(5000) }, token)).body);
    assert.equal(res.profile.displayName.length, 120);
    assert.equal(res.profile.about.length, 2000);
  } finally { await closeServer(server); }
});

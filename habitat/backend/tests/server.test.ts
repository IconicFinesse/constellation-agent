import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { AddressInfo } from 'net';
import { createServer } from '../src/server';

test('server serves the front door, health, and rejects unauthenticated API calls', async () => {
  const l1 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-l1-'));
  const l2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-l2-'));
  const server = createServer(l1, l2);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  try {
    const health = await (await fetch(`http://127.0.0.1:${port}/health`)).json() as { ok: boolean; phase: number };
    assert.equal(health.ok, true);
    assert.equal(health.phase, 2);
    const root = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(root.status, 200);
    const html = await root.text();
    assert.ok(html.includes('Constellation')); // window index or harness shell — either is a real front door
    const me = await fetch(`http://127.0.0.1:${port}/api/me`);
    assert.equal(me.status, 401);
    const missing = await fetch(`http://127.0.0.1:${port}/static/definitely-not-here.js`);
    assert.equal(missing.status, 404);
  } finally {
    server.close();
  }
});

test('the decide contract is { approved: boolean } — a malformed body is a 400, never a silent denial', async () => {
  const l1 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-l1-'));
  const l2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-l2-'));
  const server = createServer(l1, l2);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  try {
    const setupRes = await fetch(`http://127.0.0.1:${port}/api/auth/setup`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'battery-pw' }),
    });
    const { token } = (await setupRes.json()) as { token: string };
    const auth = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
    // the shape a buggy caller once sent — must NOT be read as a denial
    const bad = await fetch(`http://127.0.0.1:${port}/api/holds/call-x/decide`, {
      method: 'POST', headers: auth, body: JSON.stringify({ decision: 'approved' }),
    });
    assert.equal(bad.status, 400);
    // well-formed body, unknown hold -> 404 (validation passed, lookup failed)
    const good = await fetch(`http://127.0.0.1:${port}/api/holds/call-x/decide`, {
      method: 'POST', headers: auth, body: JSON.stringify({ approved: true }),
    });
    assert.equal(good.status, 404);
  } finally {
    server.close();
  }
});

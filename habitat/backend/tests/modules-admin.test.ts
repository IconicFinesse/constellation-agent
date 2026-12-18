// Fidelity Step 6 — admin's module removal: a writable-layer module
// can be removed through the admin endpoint (admin auth, confined to
// the layer's modules tree, versioned as a layer change); image-layer
// modules and unknown ids refuse.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createServer } from '../src/server';
import { flushVersioning, readVersionLog, noteChange } from '../src/versioning';

test('admin: removing a writable module deletes, rescans, and versions the change', async () => {
  const l1 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-adm-l1-'));
  const l2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-adm-l2-'));
  const modDir = path.join(l2, 'modules', 'brauk', 'doomed');
  fs.mkdirSync(modDir, { recursive: true });
  fs.writeFileSync(path.join(modDir, 'module.yaml'), 'title: Doomed\ndescription: A module the admin will remove.\n');
  // A real user module is committed in the layer record (agent writes
  // note their changes); seed that state so the removal has something
  // to version against.
  noteChange(l2, 'modules/brauk/doomed', 'test seed');
  await flushVersioning();

  const server = createServer(l1, l2);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const base = `http://127.0.0.1:${port}`;
  try {
    const setupRes = await fetch(`${base}/api/auth/setup`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'battery-pw' }),
    });
    const { token } = (await setupRes.json()) as { token: string };
    const H = { authorization: `Bearer ${token}` };

    const before = (await (await fetch(`${base}/api/modules`, { headers: H })).json()) as { modules: { id: string }[] };
    assert.ok(before.modules.some((m) => m.id === 'brauk/doomed'), 'the module starts in the index');

    const del = await fetch(`${base}/api/admin/modules/brauk/doomed`, { method: 'DELETE', headers: H });
    assert.equal(del.status, 200);
    const after = (await del.json()) as { modules: { id: string }[] };
    assert.ok(!after.modules.some((m) => m.id === 'brauk/doomed'), 'the rescan no longer lists it');
    assert.ok(!fs.existsSync(modDir), 'the directory is gone');

    await flushVersioning();
    const log = await readVersionLog(l2, 5);
    assert.ok(log.some((e) => e.subject.includes('module removed via admin')), 'the removal is a versioned layer change');

    const again = await fetch(`${base}/api/admin/modules/brauk/doomed`, { method: 'DELETE', headers: H });
    assert.equal(again.status, 404, 'a second removal refuses');
    const image = await fetch(`${base}/api/admin/modules/_core/admin`, { method: 'DELETE', headers: H });
    assert.equal(image.status, 404, 'image-layer modules are not removable from here');
    const traversal = await fetch(`${base}/api/admin/modules/..%2F..%2Fevil/x`, { method: 'DELETE', headers: H });
    assert.equal(traversal.status, 404, 'segment tricks do not resolve');
  } finally {
    server.close();
  }
});

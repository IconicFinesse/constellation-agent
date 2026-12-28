// Host capabilities (0.78.0): the per-module KV door behind
// host.storage, and module_scaffold — template in, loaded module out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { createServer } from '../src/server';
import { ModuleHost } from '../src/modules';
import { scaffoldModule, setScaffoldHost } from '../src/scaffold';
import { setL0Root } from '../src/files';

function req(port: number, method: string, p: string, body?: unknown, token?: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const len = data === null ? 0 : Buffer.byteLength(data);
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: { 'Content-Type': 'application/json', Connection: 'close', ...(data ? { 'Content-Length': len } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) } }, (res) => {
      let buf = ''; res.on('data', (c) => (buf += c)); res.on('end', () => resolve({ status: res.statusCode ?? 0, body: buf }));
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

test('kv door: round-trip, caps, key rules, namespace isolation', async () => {
  const l1 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-kv-l1-'));
  fs.writeFileSync(path.join(l1, 'config.json'), JSON.stringify({ port: 3417, runnerUrl: 'http://127.0.0.1:9' }));
  const server = createServer(l1);
  await new Promise<void>((r) => server.listen(3417, '127.0.0.1', () => r()));
  try {
    const setup = await req(3417, 'POST', '/api/auth/setup', { password: 'battery-pw' });
    const token = JSON.parse(setup.body).token as string;
    const kv = (m: string, mod: string, key: string, body?: unknown) => req(3417, m, `/api/modules/brauk/${mod}/kv/${key}`, body, token);

    assert.equal((await kv('PUT', 'kvmod', 'theme', { value: { mode: 'dark', n: 3 } })).status, 200);
    const got = JSON.parse((await kv('GET', 'kvmod', 'theme')).body);
    assert.deepEqual(got.value, { mode: 'dark', n: 3 });

    // The value is a plain JSON file in the module's own kv/ corner.
    const onDisk = JSON.parse(fs.readFileSync(path.join(l1, 'module-data', 'brauk', 'kvmod', 'kv', 'theme.json'), 'utf8'));
    assert.deepEqual(onDisk, { mode: 'dark', n: 3 });

    // Missing keys and other modules' namespaces are 404s.
    assert.equal((await kv('GET', 'kvmod', 'absent')).status, 404);
    assert.equal((await kv('GET', 'othermod', 'theme')).status, 404);

    // Key rules: pattern + the traversal family. ('..' never reaches
    // the handler — the URL parser normalizes dot-segments out of the
    // path before routing, so it reads as a plain 404; an encoded
    // slash survives to the handler and the key pattern refuses it.)
    assert.equal((await kv('PUT', 'kvmod', 'Bad%20Key', { value: 1 })).status, 400);
    assert.equal((await kv('PUT', 'kvmod', '%2E%2E', { value: 1 })).status, 404);
    assert.equal((await kv('PUT', 'kvmod', 'a%2Fb', { value: 1 })).status, 400);

    // The 64 KB serialized cap.
    assert.equal((await kv('PUT', 'kvmod', 'big', { value: 'x'.repeat(70_000) })).status, 413);
    assert.equal((await kv('PUT', 'kvmod', 'small-enough', { value: 'x'.repeat(60_000) })).status, 200);

    // Delete is idempotent; the key is gone after.
    assert.equal((await kv('DELETE', 'kvmod', 'theme')).status, 200);
    assert.equal((await kv('DELETE', 'kvmod', 'theme')).status, 200);
    assert.equal((await kv('GET', 'kvmod', 'theme')).status, 404);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test('module_scaffold: template in, loaded module out; refusals are clean', async () => {
  const l1 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-scaffold-l1-'));
  const l0 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-scaffold-l0-'));
  const tpl = path.join(l0, 'authoring', 'development', 'module-template');
  fs.mkdirSync(tpl, { recursive: true });
  fs.writeFileSync(path.join(tpl, 'module.yaml'), [
    'title: My Module',
    'description: What this module is, in one line',
    'icon: "◆"',
    'view: view.html',
    'store: store.ts',
    'server: server.ts',
    'seams:',
    '  - my-module-footer',
    'tools:',
    '  - name: my_module_ping',
    '    description: Answer with a stored counter, to prove the wiring',
    '    reach: storage',
    '    gate: safe',
    '    parameters: {"type":"object","properties":{}}',
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(tpl, 'store.ts'), "import type { ModuleHostApi, ModuleStore } from 'ca:host';\nexport function createStore(host: ModuleHostApi): ModuleStore {\n  return { mount(el) { el.textContent = host.moduleId; } };\n}\n");
  fs.writeFileSync(path.join(tpl, 'server.ts'), "import type { ModuleBroker } from 'ca:broker';\nexport function register(broker: ModuleBroker): void {\n  broker.tools.handle('my_module_ping', async (_args, ctx) => {\n    const n = Number((await ctx.storage.read('pings')) ?? '0') + 1;\n    await ctx.storage.write('pings', String(n));\n    return `pong (${n})`;\n  });\n}\n");
  fs.writeFileSync(path.join(tpl, 'view.html'), '<section class="card my-module">\n  <h2>My Module</h2>\n  <x-extension seam="my-module-footer"></x-extension>\n</section>\n');
  fs.writeFileSync(path.join(tpl, 'AGENTS.md'), '# <Module Name> — module notes\n\n| `my_module_ping` | safe | storage | Counter proof-of-wiring. |\n');
  setL0Root(l0);

  const imageRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-scaffold-img-'));
  const host = new ModuleHost({ imageRoot, writableRoot: path.join(l1, 'modules'), dataDir: l1, cacheDir: path.join(l1, '.module-cache') });
  setScaffoldHost(host);
  try {
    const out = await scaffoldModule(l1, { name: 'reading-list', title: 'Reading List' });
    assert.match(out, /loaded/);
    const dir = path.join(l1, 'modules', 'brauk', 'reading-list');
    const yaml = fs.readFileSync(path.join(dir, 'module.yaml'), 'utf8');
    assert.match(yaml, /title: Reading List/);
    assert.match(yaml, /reading_list_ping/);
    assert.match(yaml, /reading-list-footer/);
    assert.match(fs.readFileSync(path.join(dir, 'server.ts'), 'utf8'), /reading_list_ping/);
    assert.match(fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8'), /# Reading List/);
    const info = host.listModules().find((m) => m.id === 'brauk/reading-list');
    assert.equal(info?.status, 'loaded');
    assert.deepEqual(info?.tools.map((t) => t.name), ['reading_list_ping']);
    // The creation is a versioned layer change.
    assert.ok(fs.existsSync(path.join(l1, '.git')), 'layer repo exists after scaffold');

    await assert.rejects(() => scaffoldModule(l1, { name: 'reading-list' }), /already exists/);
    await assert.rejects(() => scaffoldModule(l1, { name: 'Bad Name' }), /name invalid/);
    await assert.rejects(() => scaffoldModule(l1, { name: '../escape' }), /name invalid/);
  } finally {
    setScaffoldHost(null);
  }
});

import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { toolByName } from '../src/tools';
import { setL0Root } from '../src/files';
import { ModuleHost } from '../src/modules';

// Layered file contract and product ownership: L0 stays readable and
// immutable, product _core is never accepted from private L2, and the
// product root wins resolution over the image fallback root.

function fixture() {
  const l0 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-l0-'));
  const l2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-l2-'));
  fs.mkdirSync(path.join(l2, 'modules'), { recursive: true });
  fs.writeFileSync(path.join(l0, 'VERSION'), 'ca2-habitat 0.103.0-test\n');
  fs.writeFileSync(path.join(l0, 'AGENTS.md'), '# factory rail\nDOX marker\n');
  const demo = path.join(l0, 'modules', '_core', 'demo');
  fs.mkdirSync(path.join(demo, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(demo, 'module.yaml'), 'title: Demo\ndescription: factory module\nview: view.html\nstore: store.ts\n');
  fs.writeFileSync(path.join(demo, 'view.html'), '<div>factory view</div>\n');
  fs.writeFileSync(path.join(demo, 'store.ts'), 'export const demo = 1;\n');
  fs.writeFileSync(path.join(demo, 'docs', 'note.md'), '# demo notes\n');
  setL0Root(l0);
  return { l0, l2 };
}

test('file tools speak three layers: L0 readable, L1 validated, L2 private', async () => {
  const { l2 } = fixture();
  const ctx = { dataDir: l2 };
  const rail = await toolByName('file_read')!.execute({ path: 'L0/AGENTS.md' }, ctx);
  assert.ok(String(rail).includes('DOX marker'), String(rail));
  const root = await toolByName('file_list')!.execute({}, ctx);
  assert.ok(String(root).includes('L0/') && String(root).includes('L1/') && String(root).includes('L2/'), String(root));
  const refusedL0 = await toolByName('file_write')!.execute({ path: 'L0/evil.txt', content: 'x' }, ctx);
  assert.ok(String(refusedL0).includes('read-only'), String(refusedL0));
  assert.ok(!fs.existsSync(path.join(l2, 'L0')), 'no fake L0 folder appears in L2');
  const noSystem = await toolByName('file_write')!.execute({ path: 'L1/modules/_core/demo/view.html', content: 'x' }, ctx);
  assert.match(String(noSystem), /system layer is unavailable/);
  const wrote = await toolByName('file_write')!.execute({ path: 'L2/note.txt', content: 'hello' }, ctx);
  assert.ok(String(wrote).startsWith('wrote'), String(wrote));
  assert.equal(fs.readFileSync(path.join(l2, 'note.txt'), 'utf8'), 'hello');
  const secret = await toolByName('file_write')!.execute({ path: '.service/auth.json', content: 'x' }, ctx);
  assert.ok(!String(secret).startsWith('wrote'), 'private reserved paths are refused');
});

test('product _core wins over factory and private _core is never discovered', async () => {
  const { l0, l2 } = fixture();
  const product = path.join(l2, 'system', 'modules', '_core', 'demo');
  fs.mkdirSync(product, { recursive: true });
  fs.writeFileSync(path.join(product, 'module.yaml'), 'title: Demo\ndescription: product module\nview: view.html\nstore: store.ts\n');
  fs.writeFileSync(path.join(product, 'view.html'), '<div>product view</div>\n');
  const privateCore = path.join(l2, 'modules', '_core', 'demo');
  fs.mkdirSync(privateCore, { recursive: true });
  fs.writeFileSync(path.join(privateCore, 'module.yaml'), 'title: Private Core\nview: p.html\n');
  fs.writeFileSync(path.join(privateCore, 'p.html'), 'PRIVATE');
  const host = new ModuleHost({
    imageRoot: path.join(l0, 'modules'),
    productRoot: path.join(l2, 'system', 'modules'),
    writableRoot: path.join(l2, 'modules'),
    dataDir: l2,
    cacheDir: path.join(l2, '.module-cache'),
  });
  const infos = await host.scan();
  const info = infos.find((m) => m.id === '_core/demo');
  assert.ok(info);
  assert.deepEqual([...info!.layers].sort(), ['image', 'system']);
  const view = host.resolveFile('_core', 'demo', 'view.html');
  assert.equal(view?.layer, 'system');
  assert.equal(fs.readFileSync(view!.file, 'utf8'), '<div>product view</div>\n');
  assert.ok(!('forkedFrom' in (info as unknown as Record<string, unknown>)));
});

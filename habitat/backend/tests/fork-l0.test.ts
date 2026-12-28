import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { toolByName } from '../src/tools';
import { forkModule, setScaffoldHost } from '../src/scaffold';
import { setL0Root } from '../src/files';
import { ModuleHost } from '../src/modules';

// 0.81.0: the agent's file tools speak the layered vocabulary (L0
// readable, writes refused) and module_fork takes a shipped module
// over whole, with provenance.

function fixture() {
  const l0 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-l0-'));
  const l1 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-l1-'));
  fs.writeFileSync(path.join(l0, 'VERSION'), 'ca2-habitat 0.81.0-test\n');
  fs.writeFileSync(path.join(l0, 'AGENTS.md'), '# fixture rail\nDOX marker\n');
  const demo = path.join(l0, 'modules', '_core', 'demo');
  fs.mkdirSync(path.join(demo, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(demo, 'module.yaml'), 'title: Demo\ndescription: fixture module\nicon: "◆"\nview: view.html\nstore: store.ts\n');
  fs.writeFileSync(path.join(demo, 'view.html'), '<div data-panel-root>demo</div>\n');
  fs.writeFileSync(path.join(demo, 'store.ts'), 'export const demo = 1;\n');
  fs.writeFileSync(path.join(demo, 'style.css'), '.demo { color: red; }\n');
  fs.writeFileSync(path.join(demo, 'docs', 'note.md'), '# demo notes\n');
  setL0Root(l0);
  return { l0, l1 };
}

test('file tools read L0 through the layered door and refuse L0 writes', async () => {
  const { l1 } = fixture();
  const ctx = { dataDir: l1 };

  const rail = await toolByName('file_read')!.execute({ path: 'L0/AGENTS.md' }, ctx);
  assert.ok(String(rail).includes('DOX marker'), String(rail));

  const root = await toolByName('file_list')!.execute({}, ctx);
  assert.ok(String(root).includes('L0/') && String(root).includes('L1/'), String(root));

  const shipped = await toolByName('file_list')!.execute({ path: 'L0/modules/_core' }, ctx);
  assert.ok(String(shipped).includes('demo/'), String(shipped));

  const refused = await toolByName('file_write')!.execute({ path: 'L0/evil.txt', content: 'x' }, ctx);
  assert.ok(String(refused).includes('read-only'), String(refused));
  assert.ok(!fs.existsSync(path.join(l1, 'L0')), 'no fake L0 folder may appear inside L1');

  const wrote = await toolByName('file_write')!.execute({ path: 'L1/note.txt', content: 'hello' }, ctx);
  assert.ok(String(wrote).startsWith('wrote'), String(wrote));
  assert.equal(fs.readFileSync(path.join(l1, 'note.txt'), 'utf8'), 'hello');
});

test('module_fork copies the whole module with provenance and refuses a second fork', async () => {
  const { l0, l1 } = fixture();
  const host = new ModuleHost({ imageRoot: path.join(l0, 'modules'), writableRoot: path.join(l1, 'modules'), dataDir: l1, cacheDir: path.join(l1, '.module-cache') });
  setScaffoldHost(host);
  try {
    const out = await forkModule(l1, { name: 'demo' });
    assert.ok(out.includes('Forked _core/demo'), out);
    const target = path.join(l1, 'modules', '_core', 'demo');
    for (const rel of ['module.yaml', 'view.html', 'store.ts', 'style.css', 'docs/note.md']) {
      assert.ok(fs.existsSync(path.join(target, rel)), `copied ${rel}`);
    }
    const rec = JSON.parse(fs.readFileSync(path.join(target, '.forked.json'), 'utf8')) as { module: string; fromImage: string; sourceTreeHash: string };
    assert.equal(rec.module, '_core/demo');
    assert.equal(rec.fromImage, 'ca2-habitat 0.81.0-test');
    assert.match(rec.sourceTreeHash, /^[0-9a-f]{64}$/);

    const info = host.listModules().find((m) => m.author === '_core' && m.name === 'demo');
    assert.ok(info, 'demo in the index');
    assert.deepEqual([...info!.layers].sort(), ['image', 'writable']);
    assert.equal(info!.forkedFrom, 'ca2-habitat 0.81.0-test');

    await assert.rejects(() => forkModule(l1, { name: 'demo' }), /already exists/);
    await assert.rejects(() => forkModule(l1, { name: 'nope' }), /no shipped module/);
  } finally {
    setScaffoldHost(null);
  }
});

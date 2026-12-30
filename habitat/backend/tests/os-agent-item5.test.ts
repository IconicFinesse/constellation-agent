// Constellation OS Item 5 — Agent as citizen, full app, contextual partner,
// and shell operator. Backend contracts: manifest context providers, shell
// tools (list/open/run), shared command vocabulary, safe list/open vs gated
// layout mutation + L2 commit evidence, and Agent/shell boundary invariants.
import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { AddressInfo } from 'node:net';
import { parseYaml } from '../src/yaml';
import { ModuleHost, validateManifest, setActiveHost } from '../src/modules';
import { createServer } from '../src/server';
import { toolByName, allTools, type ShellIntent } from '../src/tools';
import { flushVersioning, readVersionLog } from '../src/versioning';

const HABITAT = path.resolve(__dirname, '..', '..', '..');

function writeModule(root: string, author: string, name: string, files: Record<string, string>): void {
  const dir = path.join(root, author, name);
  fs.mkdirSync(dir, { recursive: true });
  for (const [f, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), content);
  }
}

function fixtureHost() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-os5-'));
  const imageRoot = path.join(base, 'image-modules');
  const l2 = path.join(base, 'l2');
  const writableRoot = path.join(l2, 'modules');
  fs.mkdirSync(imageRoot, { recursive: true });
  fs.mkdirSync(writableRoot, { recursive: true });
  const host = new ModuleHost({ imageRoot, writableRoot, dataDir: l2, cacheDir: path.join(l2, '.module-cache') });
  return { base, l2, writableRoot, host };
}

function manifestFrom(root: string, rel: string): Record<string, unknown> {
  return validateManifest(parseYaml(fs.readFileSync(path.join(root, rel), 'utf8')), path.basename(path.dirname(rel))) as unknown as Record<string, unknown>;
}

test('Item 5 context-provider declaration: strict validation, provenance and permitted same-module actions', () => {
  const ok = validateManifest({
    title: 'Provider', view: 'view.html', shell: {
      version: 1, app: true,
      commands: [
        { id: 'open', title: 'Open', action: { kind: 'route', route: '#/m/x/y' } },
        { id: 'settings', title: 'Settings', action: { kind: 'route', route: '#/m/_core/settings' } },
      ],
      context: [{ id: 'main', title: 'Provider context', description: 'Concise summary', commands: ['open', 'settings'] }],
    },
  }, 'provider');
  assert.deepEqual(ok.shell.context, [{ id: 'main', title: 'Provider context', description: 'Concise summary', commands: ['open', 'settings'] }]);

  assert.throws(() => validateManifest({ shell: { version: 1, app: false, context: [{ id: 'main', title: 'X', commands: ['missing'] }] } }, 'm'), /unknown command "missing"/);
  assert.throws(() => validateManifest({ shell: { version: 1, app: false, context: [{ id: 'main', title: 'X' }, { id: 'main', title: 'Y' }] } }, 'm'), /id duplicated/);
  assert.throws(() => validateManifest({ shell: { version: 1, app: false, context: [{ id: 'Bad Id', title: 'X' }] } }, 'm'), /id invalid/);
  assert.throws(() => validateManifest({ shell: { version: 1, app: false, context: [{ id: 'main', title: '' }] } }, 'm'), /title required/);
  assert.throws(() => validateManifest({ shell: { version: 1, app: false, context: [{ id: 'main', title: 'X', extra: true }] } }, 'm'), /unsupported field "extra"/);
  assert.throws(() => validateManifest({ shell: { version: 1, app: false, context: { id: 'main', title: 'X' } } }, 'm'), /shell\.context must be a list/);

  // Shipped reference module is the worked example; the topbar carries the
  // one canonical open-agent/open-agent-beside command vocabulary.
  const reference = validateManifest(parseYaml(fs.readFileSync(path.join(HABITAT, 'modules', '_core', 'reference', 'module.yaml'), 'utf8')), 'reference');
  assert.deepEqual(reference.shell.context.map((c) => [c.id, c.commands]), [['reference', ['open', 'settings']]]);
  const topbar = validateManifest(parseYaml(fs.readFileSync(path.join(HABITAT, 'modules', '_core', 'topbar', 'module.yaml'), 'utf8')), 'topbar');
  const menu = topbar.shell.menus.find((m) => m.id === 'constellation');
  assert.ok(menu);
  assert.ok(menu!.commands.includes('open-agent'));
  assert.ok(menu!.commands.includes('open-agent-beside'));
  const openAgent = topbar.shell.commands.find((c) => c.id === 'open-agent');
  const openBeside = topbar.shell.commands.find((c) => c.id === 'open-agent-beside');
  assert.deepEqual(openAgent?.action, { kind: 'route', route: '#/m/_core/agent' });
  assert.deepEqual(openBeside?.action, { kind: 'event', event: 'agent.open-beside' });
});

test('Item 5 context contract end-to-end: manifest declarations reach /api/modules with provenance and permitted actions', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-os5-api-'));
  writeModule(path.join(dataDir, 'modules'), 'probe', 'provider', {
    'module.yaml': `title: Provider Probe\ndescription: context probe\nview: view.html\nstore: store.ts\nshell:\n  version: 1\n  app: true\n  commands:\n    - id: open\n      title: Open Probe\n      action:\n        kind: route\n        route: "#/m/probe/provider"\n    - id: settings\n      title: Probe Settings\n      action:\n        kind: route\n        route: "#/m/_core/settings"\n  context:\n    - id: main\n      title: Probe context\n      description: Concise summary of the probe\n      commands: ["open", "settings"]\n`,
    'view.html': '<p>provider</p>',
    'store.ts': 'export function createStore() { return { mount() {} }; }\n',
  });
  const server = createServer(dataDir);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
  try {
    const setup = await fetch(`${base}/api/auth/setup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'item5-proof-pw' }) });
    const { token } = (await setup.json()) as { token: string };
    const headers = { authorization: `Bearer ${token}` };
    const res = await fetch(`${base}/api/modules`, { headers });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { modules: { id: string; shell: { context: { id: string; title: string; description: string; commands: string[] }[] } }[] };
    const provider = body.modules.find((m) => m.id === 'probe/provider');
    assert.deepEqual(provider?.shell.context, [{ id: 'main', title: 'Probe context', description: 'Concise summary of the probe', commands: ['open', 'settings'] }]);
    const intents = await (await fetch(`${base}/api/shell/intents?since=0`, { headers })).json() as { ok: boolean; seq: number; intents: unknown[] };
    assert.deepEqual(intents, { ok: true, seq: 0, intents: [] });
  } finally {
    server.close();
    server.closeAllConnections?.();
  }
});

test('Item 5 context provider runtime contract: provenance, permitted actions, disappearance; no neighbor coupling in Agent', () => {
  const hostTs = fs.readFileSync(path.join(HABITAT, 'window', 'src', 'host.ts'), 'utf8');
  assert.match(hostTs, /publishContext\(ownerId: string, contextId: string, value: ShellContextValue\)/);
  assert.match(hostTs, /listContexts\(\)/);
  assert.match(hostTs, /provenance: \{ ownerId: m\.id, ownerTitle: m\.title, contextId: ctx\.id, providerTitle: ctx\.title \}/);
  assert.match(hostTs, /if \(!live \|\| !live\.summary\) continue;/);
  assert.match(hostTs, /if \(actions === null \|\| actions\.some\(\(ref\) => !allowed\.has\(ref\)\)\) return false;/);
  assert.match(hostTs, /clearContextsForOwner\(leaving\)/);
  assert.match(hostTs, /if \(owner && owner !== this\.mountedId\) this\.clearContextsForOwner\(owner\)/);
  assert.match(hostTs, /shell-beside/);
  assert.match(hostTs, /mountInto\(bodyEl, info\.author, info\.name, 'view\.html'/);
  const refStore = fs.readFileSync(path.join(HABITAT, 'modules', '_core', 'reference', 'store.ts'), 'utf8');
  assert.match(refStore, /host\.shell\.publishContext\('reference'/);
  assert.match(refStore, /host\.shell\.clearContext\('reference'\)/);
  const agentStore = fs.readFileSync(path.join(HABITAT, 'modules', '_core', 'agent', 'store.ts'), 'utf8');
  assert.match(agentStore, /host\.shell\.listContexts\(\)/);
  assert.match(agentStore, /Provided by \$\{ctx\.provenance\.ownerTitle\}/);
  assert.match(agentStore, /this\.host\.shell\.runCommand\(action\.id\)/);
  assert.match(agentStore, /ctx\.actions\.length/);
  assert.doesNotMatch(agentStore, /querySelector\([^)]*(neighbor|file-explorer|settings-pane)/, 'Agent context strip never reaches into neighbor DOM');
  // Typed end-to-end contract is present in both host declaration surfaces.
  const caHost = fs.readFileSync(path.join(HABITAT, 'backend', 'module-types', 'ca-host.d.ts'), 'utf8');
  const apiTs = fs.readFileSync(path.join(HABITAT, 'window', 'src', 'api.ts'), 'utf8');
  assert.match(caHost, /listContexts\(\): Promise<ShellContextInfo\[\]>/);
  assert.match(caHost, /publishContext\(contextId: string, value: ShellContextValue\): Promise<boolean>/);
  assert.match(caHost, /context: \{ id: string; title: string; description: string; commands: string\[\] \}\[\]/);
  assert.match(apiTs, /context: \{ id: string; title: string; description: string; commands: string\[\] \}\[\]/);
});

test('Item 5 Agent citizen/full-app coordination: shared session, independent presence, no conflicting active-Space claim', () => {
  const root = path.join(HABITAT, 'modules', '_core', 'agent');
  const manifest = validateManifest(parseYaml(fs.readFileSync(path.join(root, 'module.yaml'), 'utf8')), 'agent');
  assert.equal(manifest.shell.application, true);
  assert.equal(manifest.shell.launcher, true);
  assert.equal(manifest.view, 'view.html');
  assert.equal(manifest.citizenView, 'citizen.html');
  assert.equal(manifest.store, 'store-citizen.ts');
  assert.ok(fs.existsSync(path.join(root, manifest.view!)));
  assert.ok(fs.existsSync(path.join(root, manifest.citizenView!)));
  const view = fs.readFileSync(path.join(root, 'view.html'), 'utf8');
  const citizen = fs.readFileSync(path.join(root, 'citizen.html'), 'utf8');
  assert.match(view, /id="agent-context"/);
  assert.doesNotMatch(view, /citizen-cluster/, 'full app view keeps citizen presence independent');
  assert.match(citizen, /id="citizen-cluster"/);
  assert.match(citizen, /id="citizen-beside"/);
  const citizenTs = fs.readFileSync(path.join(root, 'citizen.ts'), 'utf8');
  assert.match(citizenTs, /localStorage\.getItem\('ca2-agent-presence'\)/);
  assert.match(citizenTs, /localStorage\.setItem\('ca2-agent-presence'/);
  assert.match(citizenTs, /\?s=\$\{encodeURIComponent\(sid\)\}/, 'quick-presence expand preserves the existing session');
  assert.match(citizenTs, /host\.shell\.openApp\(host\.moduleId, \{ mode: 'beside' \}\)/);
  const store = fs.readFileSync(path.join(root, 'store.ts'), 'utf8');
  assert.match(store, /this\.host\.surface\?\.spaceId/);
  assert.match(store, /this\.host\.shell\.activeSpace\(\)\?\.id/);
  assert.match(store, /host\.events\.on\('agent\.open-beside'/);
  const agentSources = fs.readdirSync(root).filter((f) => f.endsWith('.ts')).map((f) => fs.readFileSync(path.join(root, f), 'utf8')).join('\n');
  assert.doesNotMatch(agentSources, /setActiveSpace\(/, 'Agent never claims active Space state');
  assert.doesNotMatch(agentSources, /spaceInstructions|buildDoxContext|instructionsFor/, 'active-Space instructions stay on the engine path');
  const spacesStore = fs.readFileSync(path.join(HABITAT, 'modules', '_core', 'spaces', 'store.ts'), 'utf8');
  assert.match(spacesStore, /host\.shell\.setActiveSpace\(/);
  const serverTs = fs.readFileSync(path.join(HABITAT, 'backend', 'src', 'server.ts'), 'utf8');
  assert.match(serverTs, /spaceInstructions: \(id\) => SPACES\.instructionsFor\(id\)/);
  const storeCitizen = fs.readFileSync(path.join(root, 'store-citizen.ts'), 'utf8');
  assert.match(storeCitizen, /if \(cluster && compact && avatar\)/);
});

test('Item 5 shell tools: one command vocabulary, safe list/open, ownership validation, no private-state writes', async () => {
  const { l2, writableRoot, host } = fixtureHost();
  writeModule(writableRoot, 'probe', 'alpha', {
    'module.yaml': `title: Alpha App\ndescription: Alpha description\nicon: a\nview: view.html\nshell:\n  version: 1\n  app: true\n  commands:\n    - id: open\n      title: Open Alpha\n      category: Probe\n      keywords: ["alpha"]\n      action:\n        kind: route\n        route: "#/m/probe/alpha"\n    - id: settings\n      title: Alpha Settings\n      category: Probe\n      action:\n        kind: route\n        route: "#/m/_core/settings"\n    - id: disabled\n      title: Disabled Alpha\n      enabled: false\n      action:\n        kind: event\n        event: alpha.disabled\n  context:\n    - id: main\n      title: Alpha context\n      description: Concise alpha summary\n      commands: ["open", "settings"]\n`,
    'view.html': '<p>alpha</p>',
  });
  writeModule(writableRoot, 'probe', 'neighbor', {
    'module.yaml': `title: Neighbor\ndescription: Neighbor private app\nview: view.html\nshell:\n  version: 1\n  app: true\n`,
    'view.html': '<p>neighbor-secret-xyz</p>',
  });
  writeModule(writableRoot, 'probe', 'internal', {
    'module.yaml': `title: Internal\nview: view.html\nshell:\n  version: 1\n  app: false\n`,
    'view.html': '<p>internal</p>',
  });
  await host.scan();
  setActiveHost(host);
  try {
    const list = toolByName('shell_list')!;
    assert.equal(list.risk, 'safe');
    assert.equal(list.parallel, true);
    const listed = JSON.parse(await list.execute({}, { dataDir: l2 }) as string) as {
      apps: { id: string; route: string; launcher: boolean }[];
      commands: { id: string; localId: string; ownerId: string; title: string; enabled: boolean }[];
      contextProviders: { id: string; contextId: string; ownerId: string; actions: { id: string; title: string }[]; provenance: { ownerId: string; contextId: string; providerTitle: string } }[];
    };
    assert.ok(listed.apps.some((a) => a.id === 'probe/alpha' && a.route === '#/m/probe/alpha'));
    assert.ok(!listed.apps.some((a) => a.id === 'probe/internal'), 'internal non-app is not in the app catalog');
    assert.ok(listed.commands.some((c) => c.id === 'probe/alpha:open' && c.ownerId === 'probe/alpha' && c.localId === 'open'));
    assert.ok(listed.commands.some((c) => c.id === 'probe/alpha:disabled' && c.enabled === false));
    assert.deepEqual(listed.contextProviders.map((c) => [c.id, c.provenance]), [['probe/alpha:main', { ownerId: 'probe/alpha', ownerTitle: 'Alpha App', contextId: 'main', providerTitle: 'Alpha context' }]]);
    assert.deepEqual(listed.contextProviders[0].actions.map((a) => a.id), ['probe/alpha:open', 'probe/alpha:settings']);
    const raw = await list.execute({ kind: 'all' }, { dataDir: l2 }) as string;
    assert.doesNotMatch(raw, /neighbor-secret-xyz/, 'neighbor private view data never leaks');
    assert.ok(!listed.contextProviders.some((c) => c.ownerId === 'probe/neighbor'), 'no context without its own provider contract');
    const filtered = JSON.parse(await list.execute({ kind: 'commands', query: 'alpha settings' }, { dataDir: l2 }) as string) as { commands: { id: string }[] };
    assert.deepEqual(filtered.commands.map((c) => c.id), ['probe/alpha:settings']);

    const openApp = toolByName('shell_open_app')!;
    assert.equal(openApp.risk, 'safe');
    const intents: ShellIntent[] = [];
    const out = await openApp.execute({ app: 'probe/alpha', mode: 'beside' }, { dataDir: l2, shellIntent: (i) => intents.push(i) });
    assert.match(out as string, /opened Alpha App \(probe\/alpha\) beside/);
    assert.deepEqual(intents, [{ kind: 'open-app', app: 'probe/alpha', mode: 'beside' }]);
    await openApp.execute({ app: 'probe/alpha' }, { dataDir: l2, shellIntent: (i) => intents.push(i) });
    assert.deepEqual(intents[1], { kind: 'open-app', app: 'probe/alpha', mode: 'focused' });
    await assert.rejects(openApp.execute({ app: 'probe/missing' }, { dataDir: l2 }), /not a loaded application/);
    await assert.rejects(openApp.execute({ app: 'probe/internal' }, { dataDir: l2 }), /not a loaded application/);
    await assert.rejects(openApp.execute({ app: 'probe/alpha', mode: 'floating' }, { dataDir: l2 }), /mode must be focused\|beside/);

    const runCmd = toolByName('shell_run_command')!;
    assert.equal(runCmd.risk, 'safe');
    const cmdOut = await runCmd.execute({ command: 'probe/alpha:open' }, { dataDir: l2, shellIntent: (i) => intents.push(i) });
    assert.match(cmdOut as string, /ran probe\/alpha:open/);
    assert.deepEqual(intents[2], { kind: 'run-command', commandId: 'probe/alpha:open' });
    await assert.rejects(runCmd.execute({ command: 'probe/alpha:disabled' }, { dataDir: l2 }), /disabled/);
    await assert.rejects(runCmd.execute({ command: 'probe/alpha:missing' }, { dataDir: l2 }), /undeclared shell command/);
    await assert.rejects(runCmd.execute({ command: 'probe/neighbor:open' }, { dataDir: l2 }), /undeclared shell command/);

    // Safe list/open/run never write private state or create L2 commits.
    await flushVersioning();
    assert.deepEqual(await readVersionLog(l2, 10), []);
    for (const dir of ['spaces', 'dashboard', 'memory', 'identity']) {
      const p = path.join(l2, dir);
      assert.equal(fs.existsSync(p), false, `shell list/open must not write ${dir}`);
    }
    // Shell tools carry no path/URL/secret/approval parameters.
    for (const name of ['shell_list', 'shell_open_app', 'shell_run_command']) {
      const tool = allTools().find((t) => t.name === name)!;
      const props = Object.keys((tool.parameters as { properties?: Record<string, unknown> }).properties ?? {});
      assert.ok(props.every((p) => ['kind', 'query', 'app', 'mode', 'command'].includes(p)), `${name} exposes only shell vocabulary parameters`);
    }
  } finally {
    setActiveHost(null);
  }
});

test('Item 5 tool risk flags: list/open safe, layout mutations gated; gated space write records L2 commit evidence', async () => {
  for (const name of ['shell_list', 'shell_open_app', 'shell_run_command']) assert.equal(toolByName(name)?.risk, 'safe', `${name} is safe`);
  for (const name of ['space_create', 'space_add_surface', 'space_remove_surface', 'space_set_mode', 'space_focus', 'space_set_placement', 'dashboard_add_tile', 'dashboard_remove_tile', 'dashboard_move_tile', 'dashboard_set_span', 'dashboard_configure_tile']) {
    assert.equal(toolByName(name)?.risk, 'gated', `${name} requires consent`);
    assert.match(toolByName(name)?.description ?? '', /GATED/i, `${name} names its gated risk`);
  }
  const l2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-os5-l2-'));
  const create = toolByName('space_create')!;
  await create.execute({ id: 'layout-proof', title: 'Layout Proof' }, { dataDir: l2 });
  await flushVersioning();
  const log = await readVersionLog(l2, 10);
  assert.ok(log.some((e) => /spaces write: spaces\/layout-proof\/space\.yaml/.test(e.subject)), `L2 commit recorded: ${JSON.stringify(log)}`);
  const setMode = toolByName('space_set_mode')!;
  await setMode.execute({ space: 'layout-proof', mode: 'tiling' }, { dataDir: l2 });
  await flushVersioning();
  const log2 = await readVersionLog(l2, 10);
  assert.ok(log2.some((e) => /spaces write: spaces\/layout-proof\/space\.yaml/.test(e.subject)));
  assert.ok(log2.length >= 2, 'repeated layout changes each record an L2 change');
});

test('Item 5 shell boundary: commands cannot bypass approvals, payment, key custody, restarts, or storage isolation', () => {
  const toolsSrc = fs.readFileSync(path.join(HABITAT, 'backend', 'src', 'tools.ts'), 'utf8');
  const shellBlock = toolsSrc.slice(toolsSrc.indexOf("name: 'shell_list'"), toolsSrc.indexOf("name: 'space_set_placement'"));
  assert.ok(shellBlock.length > 1000);
  assert.doesNotMatch(shellBlock, /requestHold|GateBroker|approve|payment|apiKey|provider-key|service\s+restart|restartService|docker|exec\(|storageRoot|readFile/i, 'shell tools have no approval/payment/key/restart/storage backdoor');
  assert.doesNotMatch(shellBlock, /fs\./, 'shell tools do not touch the filesystem directly');
  // Manifest validation still allowlists only about/sign-out system actions;
  // a shell-run event must be namespaced and a route must be a hash route.
  const modulesSrc = fs.readFileSync(path.join(HABITAT, 'backend', 'src', 'modules.ts'), 'utf8');
  assert.match(modulesSrc, /const SYSTEM_ACTIONS = new Set\(\['about', 'sign-out'\]\);/);
  assert.throws(() => validateManifest({ shell: { version: 1, app: false, commands: [{ id: 'x', title: 'X', action: { kind: 'system', system: 'restart-service' } }] } }, 'm'), /system must be about or sign-out/);
  assert.throws(() => validateManifest({ shell: { version: 1, app: false, commands: [{ id: 'x', title: 'X', action: { kind: 'event', event: 'evil' } }] } }, 'm'), /namespaced event/);
  // Agent store's context actions come only from host.shell.runCommand over
  // declared permission lists; no direct fetch or host.api write in renderContexts.
  const agentStore = fs.readFileSync(path.join(HABITAT, 'modules', '_core', 'agent', 'store.ts'), 'utf8');
  const ctxBlock = agentStore.slice(agentStore.indexOf('async renderContexts()'), agentStore.indexOf('async init()'));
  assert.doesNotMatch(ctxBlock, /host\.api\.|fetch\(|storage\.|localStorage/);
  assert.match(ctxBlock, /this\.host\.shell\.runCommand\(action\.id\)/);
});

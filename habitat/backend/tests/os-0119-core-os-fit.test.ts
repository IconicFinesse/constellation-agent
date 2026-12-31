// Constellation OS 0.119.0 — remaining core apps (Spaces, Agent, Admin,
// Settings) join the shell contract, and the citizen's small follow-ups:
// keyboard resize grips and click-to-open images.
import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseYaml } from '../src/yaml';
import { validateManifest } from '../src/modules';

const HABITAT = path.resolve(__dirname, '..', '..', '..');
const read = (rel: string): string => fs.readFileSync(path.join(HABITAT, rel), 'utf8');

function manifest(name: string) {
  return validateManifest(parseYaml(read(`modules/_core/${name}/module.yaml`)), name);
}

test('0.119.0 remaining core apps declare valid commands, menus and context', () => {
  const expected: Record<string, {
    commands: string[];
    menu: string[];
    contextId: string;
    context: string[];
    routes: Record<string, string>;
    events: Record<string, string>;
  }> = {
    spaces: {
      commands: ['open', 'overview', 'refresh'],
      menu: ['open', 'overview', 'refresh'],
      contextId: 'spaces',
      context: ['open', 'overview', 'refresh'],
      routes: { open: '#/m/_core/spaces', overview: '#/m/_core/spaces?overview=1' },
      events: { refresh: 'spaces.refresh' },
    },
    agent: {
      commands: ['open', 'open-beside', 'new-session', 'refresh'],
      menu: ['open', 'open-beside', 'new-session', 'refresh'],
      contextId: 'agent',
      context: ['open', 'new-session', 'refresh'],
      routes: { open: '#/m/_core/agent' },
      events: {
        'open-beside': 'agent.open-beside',
        'new-session': 'agent.new-session',
        refresh: 'agent.refresh',
      },
    },
    admin: {
      commands: ['open', 'modules', 'status', 'refresh'],
      menu: ['open', 'modules', 'status', 'refresh'],
      contextId: 'admin',
      context: ['open', 'refresh'],
      routes: {
        open: '#/m/_core/admin',
        modules: '#/m/_core/admin?tab=Modules',
        status: '#/m/_core/admin?tab=Status',
      },
      events: { refresh: 'admin.refresh' },
    },
    settings: {
      commands: ['open', 'provider', 'about-agent', 'refresh'],
      menu: ['open', 'provider', 'about-agent', 'refresh'],
      contextId: 'settings',
      context: ['open', 'provider', 'about-agent', 'refresh'],
      routes: {
        open: '#/m/_core/settings',
        provider: '#/m/_core/settings?page=_core%2Fsettings%3Aprovider',
        'about-agent': '#/m/_core/settings?page=_core%2Fagent-page%3Aabout',
      },
      events: { refresh: 'settings.refresh' },
    },
  };
  for (const [name, exp] of Object.entries(expected)) {
    const m = manifest(name);
    assert.equal(m.shell.application, true, `${name}: app`);
    assert.deepEqual(m.shell.commands.map((c) => c.id), exp.commands, `${name}: command ids`);
    for (const [id, route] of Object.entries(exp.routes)) {
      const cmd = m.shell.commands.find((c) => c.id === id);
      assert.deepEqual(cmd?.action, { kind: 'route', route }, `${name}: ${id} route`);
    }
    for (const [id, ev] of Object.entries(exp.events)) {
      const cmd = m.shell.commands.find((c) => c.id === id);
      assert.deepEqual(cmd?.action, { kind: 'event', event: ev }, `${name}: ${id} event`);
    }
    assert.equal(m.shell.menus.length, 1, `${name}: one menu`);
    assert.deepEqual(m.shell.menus[0].commands, exp.menu, `${name}: menu commands`);
    assert.equal(m.shell.context.length, 1, `${name}: one context`);
    assert.equal(m.shell.context[0].id, exp.contextId, `${name}: context id`);
    assert.deepEqual(m.shell.context[0].commands, exp.context, `${name}: context actions`);
  }
});

test('0.119.0 core app stores publish context and wire their event commands', () => {
  const stores: Record<string, string> = {
    spaces: read('modules/_core/spaces/store.ts'),
    agent: read('modules/_core/agent/store.ts'),
    admin: read('modules/_core/admin/store.ts'),
    settings: read('modules/_core/settings/store.ts'),
  };
  for (const [name, src] of Object.entries(stores)) {
    assert.match(src, new RegExp(`host\\.shell\\.publishContext\\('${name}'`), `${name}: publishes context`);
    assert.match(src, new RegExp(`host\\.shell\\.clearContext\\('${name}'\\)`), `${name}: clears context`);
  }

  // Spaces: refresh re-reads the current Space or overview; context tracks it.
  assert.match(stores.spaces, /host\.events\.on\('spaces\.refresh'/);
  assert.match(stores.spaces, /Spaces — overview with \$\{spacesList\.length\}/);
  assert.match(stores.spaces, /Spaces — \$\{current\.title\}/);

  // Agent: new-session and refresh commands share one implementation; context
  // is only published while Agent is the active app.
  assert.match(stores.agent, /host\.events\.on\('agent\.new-session'/);
  assert.match(stores.agent, /host\.events\.on\('agent\.refresh'/);
  assert.match(stores.agent, /startNewSession\(\): void/);
  assert.match(stores.agent, /activeApp\(\)\?\.id === host\.moduleId/);
  assert.match(stores.agent, /Agent — \$\{surface\.sessionId \? 'conversation open' : 'new conversation'\}/);

  // Admin: context names the current tab; refresh re-renders that tab and
  // hash commands switch tabs without remounting.
  assert.match(stores.admin, /host\.events\.on\('admin\.refresh'/);
  assert.match(stores.admin, /window\.addEventListener\('hashchange', onHashChange\)/);
  assert.match(stores.admin, /function tabFromHash\(\): Tab \| null/);
  assert.match(stores.admin, /currentTab = tab/);
  assert.match(stores.admin, /Admin — viewing \$\{currentTab\}/);

  // Settings: context names the page; refresh reloads the registry.
  assert.match(stores.settings, /host\.events\.on\('settings\.refresh'/);
  assert.match(stores.settings, /Settings — viewing \$\{page\.title\}/);
  assert.match(stores.settings, /void publishContext\(page\)/);
});

test('0.119.0 citizen image opens the full chat and resize grips are keyboard buttons', () => {
  const html = read('modules/_core/agent/citizen.html');
  assert.match(html, /<button id="citizen-head-open"[^>]*aria-label="Open the full chat page"/);
  assert.match(html, /<button class="citizen-avatar"[^>]*aria-label="Open chat — drag to move"/);
  assert.match(html, /<button class="citizen-resize"[^>]*aria-label="Resize panel height:[^"]*"[^>]*aria-keyshortcuts="ArrowUp ArrowDown"/);
  assert.match(html, /<button class="citizen-resize-x"[^>]*aria-label="Resize panel width:[^"]*"[^>]*aria-keyshortcuts="ArrowLeft ArrowRight"/);
  assert.doesNotMatch(html, /<div class="citizen-resize/, 'resize grips are no longer divs');
  assert.equal((html.match(/class="citizen-resize(-x)?"/g) ?? []).length, 2, 'two resize grips');

  const css = read('modules/_core/agent/style.css');
  assert.match(css, /\.citizen-head-avatar-btn\s*\{[^}]*background: transparent/);
  assert.match(css, /\.citizen-head-avatar-btn:focus-visible/);
  assert.match(css, /\.citizen-resize\s*\{[^}]*appearance: none/);
  assert.match(css, /\.citizen-resize-x\s*\{[^}]*appearance: none/);
  assert.match(css, /\.citizen-resize:focus-visible, \.citizen-resize-x:focus-visible/);

  const ts = read('modules/_core/agent/citizen.ts');
  assert.match(ts, /querySelector\('#citizen-head-open'\)\?\.addEventListener\('click', openFullAgent\)/);
  assert.match(ts, /const resizeHeightBy = \(delta: number\): void/);
  assert.match(ts, /const resizeWidthBy = \(delta: number\): void/);
  assert.match(ts, /resize\.addEventListener\('keydown'/);
  assert.match(ts, /resizeX\?\.addEventListener\('keydown'/);
  assert.match(ts, /ev\.key === 'ArrowUp' \? 24 : -24/);
  assert.match(ts, /ev\.key === 'ArrowRight' \? 24 : -24/);
});

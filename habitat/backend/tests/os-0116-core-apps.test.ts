// Constellation OS 0.116.0 — core app OS participation.
// Manifest contracts (commands, active-app menus, context providers) for
// Documentation, Files, Time Travel, Skills and Approvals, plus the
// runtime wiring invariants that make those declarations live.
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

test('0.116.0 core apps declare commands, active-app menus and context with valid references', () => {
  const expected: Record<string, { commands: string[]; menu: string[]; contextId: string; context: string[]; events: Record<string, string> }> = {
    documentation: {
      commands: ['open'], menu: ['open'], contextId: 'documentation', context: ['open'], events: {},
    },
    'file-explorer': {
      commands: ['open', 'refresh', 'up', 'new-file', 'new-folder'],
      menu: ['open', 'up', 'refresh', 'new-file', 'new-folder'],
      contextId: 'files', context: ['open', 'refresh', 'up'],
      events: {
        refresh: 'file-explorer.refresh',
        up: 'file-explorer.up',
        'new-file': 'file-explorer.new-file',
        'new-folder': 'file-explorer.new-folder',
      },
    },
    'time-travel': {
      commands: ['open', 'refresh', 'layer-private', 'layer-system', 'layer-all'],
      menu: ['open', 'refresh', 'layer-private', 'layer-system', 'layer-all'],
      contextId: 'time-travel', context: ['open', 'refresh'],
      events: {
        refresh: 'time-travel.refresh',
        'layer-private': 'time-travel.layer-private',
        'layer-system': 'time-travel.layer-system',
        'layer-all': 'time-travel.layer-all',
      },
    },
    skills: {
      commands: ['open', 'refresh'], menu: ['open', 'refresh'], contextId: 'skills', context: ['open', 'refresh'],
      events: { refresh: 'skills.refresh' },
    },
    approvals: {
      commands: ['open', 'refresh'], menu: ['open', 'refresh'], contextId: 'approvals', context: ['open', 'refresh'],
      events: { refresh: 'approvals.refresh' },
    },
  };
  for (const [name, exp] of Object.entries(expected)) {
    const m = manifest(name);
    assert.equal(m.shell.application, true, `${name}: app`);
    assert.equal(m.shell.launcher, true, `${name}: launcher`);
    assert.deepEqual(m.shell.commands.map((c) => c.id), exp.commands, `${name}: command ids`);
    const open = m.shell.commands.find((c) => c.id === 'open');
    assert.deepEqual(open?.action, { kind: 'route', route: `#/m/_core/${name}` }, `${name}: open route`);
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

test('0.116.0 core app stores publish and clear their declared context, and wire event commands', () => {
  const stores: Record<string, string> = {
    documentation: read('modules/_core/documentation/store.ts'),
    'file-explorer': read('modules/_core/file-explorer/store.ts'),
    'time-travel': read('modules/_core/time-travel/store.ts'),
    skills: read('modules/_core/skills/store.ts'),
    approvals: read('modules/_core/approvals/store.ts'),
  };
  const contextIds: Record<string, string> = {
    documentation: 'documentation', 'file-explorer': 'files', 'time-travel': 'time-travel', skills: 'skills', approvals: 'approvals',
  };
  for (const [name, src] of Object.entries(stores)) {
    assert.match(src, new RegExp(`publishContext\\('${contextIds[name]}'`), `${name}: publishes context`);
    assert.match(src, new RegExp(`clearContext\\('${contextIds[name]}'\\)`), `${name}: clears context`);
  }
  // Documentation: context tracks the document currently being read.
  assert.match(stores.documentation, /Documentation — reading/);
  assert.match(stores.documentation, /current = entry/);
  // Files: events drive refresh/up/create; context tracks path and item count.
  assert.match(stores['file-explorer'], /host\.events\.on\('file-explorer\.refresh'/);
  assert.match(stores['file-explorer'], /host\.events\.on\('file-explorer\.up'/);
  assert.match(stores['file-explorer'], /host\.events\.on\('file-explorer\.new-file'/);
  assert.match(stores['file-explorer'], /host\.events\.on\('file-explorer\.new-folder'/);
  assert.match(stores['file-explorer'], /Files — \$\{displayPath\(cwd\)\}/);
  assert.match(stores['file-explorer'], /inL2\(cwd\)\) openCreate\('file'\)/);
  // Time Travel: layer events use setScope; context tracks scope/filter/count.
  assert.match(stores['time-travel'], /host\.events\.on\('time-travel\.refresh'/);
  assert.match(stores['time-travel'], /host\.events\.on\('time-travel\.layer-private'/);
  assert.match(stores['time-travel'], /host\.events\.on\('time-travel\.layer-system'/);
  assert.match(stores['time-travel'], /host\.events\.on\('time-travel\.layer-all'/);
  assert.match(stores['time-travel'], /Time Travel — \$\{label\}/);
  assert.match(stores['time-travel'], /function setScope\(next: TimeScope\)/);
  // Skills: refresh reloads, selection is visible and named in context.
  assert.match(stores.skills, /host\.events\.on\('skills\.refresh'/);
  assert.match(stores.skills, /classList\.add\('selected'\)/);
  assert.match(stores.skills, /aria-pressed/);
  assert.match(stores.skills, /Skills — reading/);
  // Approvals: refresh reloads; empty and error states publish context.
  assert.match(stores.approvals, /host\.events\.on\('approvals\.refresh'/);
  assert.match(stores.approvals, /approvals-empty/);
  assert.match(stores.approvals, /Approvals — nothing is waiting on you\./);
});

test('0.116.0 core app views and responsive polish are present', () => {
  const filesView = read('modules/_core/file-explorer/view.html');
  assert.equal((filesView.match(/aria-label=/g) ?? []).length, 6, 'Files toolbar/path labels');
  for (const label of ['Go to parent folder', 'Go to home folder', 'Refresh current folder', 'Create file', 'Create folder', 'Current folder path']) {
    assert.ok(filesView.includes(`aria-label="${label}"`), `Files label: ${label}`);
  }
  const filesStore = read('modules/_core/file-explorer/store.ts');
  assert.match(filesStore, /setAttribute\('aria-label', `Select \$\{e\.name\}`\)/);
  assert.match(filesStore, /setAttribute\('aria-label', `Actions for \$\{e\.name\}`\)/);

  const skillsCss = read('modules/_core/skills/style.css');
  assert.match(skillsCss, /\.skills-item\.selected/);
  assert.match(skillsCss, /@media \(max-width: 820px\)[\s\S]*?\.skills-layout \{ flex-direction: column; \}/);
  assert.match(skillsCss, /\.skills-list \{[^}]*overflow: auto/);

  const ttCss = read('modules/_core/time-travel/style.css');
  assert.match(ttCss, /\.tt-side-tools \{[^}]*flex-wrap: wrap/);

  const approvalsView = read('modules/_core/approvals/view.html');
  assert.match(approvalsView, /data-role="refresh"/);
  const approvalsCss = read('modules/_core/approvals/style.css');
  assert.match(approvalsCss, /\.approvals-empty \{[^}]*text-align: center/);
  assert.match(approvalsCss, /\.approvals-root \{ max-width: 760px; margin: 0 auto; \}/);
});

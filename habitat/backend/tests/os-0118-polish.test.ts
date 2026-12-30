// Constellation OS 0.118.0 — visual polish pass and the agent-page
// ownership decision. These checks guard the decisions that are easy to
// regress while styling: agent-page is a Settings pane (not an app route),
// every former link points at Agent chat, and the visual fixes stay in
// the core module sources.
import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseYaml } from '../src/yaml';
import { validateManifest } from '../src/modules';

const HABITAT = path.resolve(__dirname, '..', '..', '..');
const read = (rel: string): string => fs.readFileSync(path.join(HABITAT, rel), 'utf8');

test('0.118.0 agent-page is a Settings → Agent pane, not an app route', () => {
  const m = validateManifest(parseYaml(read('modules/_core/agent-page/module.yaml')), 'agent-page');
  assert.equal(m.shell.application, false, 'agent-page is not an app');
  assert.equal(m.shell.launcher, false, 'agent-page is not in the launcher');
  assert.equal(m.surfaces.length, 0, 'agent-page has no app surface');
  assert.equal(m.shell.settings.length, 1, 'one Settings pane');
  const pane = m.shell.settings[0];
  assert.equal(pane.id, 'about');
  assert.equal(pane.title, 'About Constellation Agent');
  assert.equal(pane.category, 'Agent');
  assert.equal(pane.icon, 'smart_toy');
  assert.equal(pane.view, 'view.html');
  assert.equal(pane.store, undefined, 'static reference pane — no store');
});

test('0.118.0 agent-page view links to the real edit doors and chat', () => {
  const view = read('modules/_core/agent-page/view.html');
  assert.match(view, /href="#\/m\/_core\/agent"/, 'opens Agent chat');
  assert.match(view, /href="#\/m\/_core\/settings\?page=_core%2Fsettings%3Aidentity-soul"/, 'Agent soul link');
  assert.match(view, /href="#\/m\/_core\/settings\?page=_core%2Fsettings%3Aidentity-user"/, 'About Brauk link');
  assert.match(view, /href="#\/m\/brauk\/memory-atlas"/, 'Memory Atlas link');
  assert.match(view, /astro?naut_no_bg\.webp/, 'existing window artwork');
});

test('0.118.0 every former agent-page entry point lands on Agent chat or the Settings pane', () => {
  const agent = read('modules/_core/agent/store.ts');
  assert.match(agent, /openSettings\('_core\/agent-page', 'about'\)/, 'Agent footer opens the Settings pane');
  assert.doesNotMatch(agent, /navigate\('#\/m\/_core\/agent-page'\)/, 'no stale agent-page route');

  const panels = read('modules/_core/panels/panel.ts');
  assert.match(panels, /name: 'agent'/, 'Launchpad Agent chip targets the chat module');
  assert.doesNotMatch(panels, /name: 'agent-page'/, 'Launchpad no longer targets agent-page');
  assert.match(panels, /label: 'Starlog', icon: 'monitoring'/, 'Starlog chip icon matches its manifest');

  const spaces = read('modules/_core/spaces/store.ts');
  assert.match(spaces, /host\.navigate\('#\/m\/_core\/agent'\)/, 'Spaces example opens Agent chat');
  assert.doesNotMatch(spaces, /#\/m\/_core\/agent-page/, 'no stale Spaces example route');

  const admin = read('modules/_core/admin/store.ts');
  assert.match(admin, /route\('#\/m\/_core\/agent'\)/, 'Admin shortcut opens Agent chat');
  assert.doesNotMatch(admin, /#\/m\/_core\/agent-page/, 'no stale Admin route');
});

test('0.118.0 core visual polish hooks are present', () => {
  const settingsStore = read('modules/_core/settings/store.ts');
  assert.match(settingsStore, /page\.ownerId !== '_core\/settings'/, 'Settings panes drop the redundant owner subline');
  assert.match(settingsStore, /page\.ownerTitle !== page\.title/, 'owner subline is dropped when it repeats the title');
  assert.match(read('modules/_core/agent/store.ts'), /setAttribute\('aria-label', title\)/, 'Agent footer buttons carry aria-labels');
  const settingsCss = read('modules/_core/settings/style.css');
  assert.match(settingsCss, /opacity: \.62/, 'disabled buttons keep readable contrast');
  assert.match(settingsCss, /rgba\(12, 21, 36, 0\.46\)/, 'Settings content surface is stronger');

  const docsStore = read('modules/_core/documentation/store.ts');
  assert.match(docsStore, /b\.dataset\.docPath = d\.path/, 'docs links carry a path key');
  assert.match(docsStore, /link\.setAttribute\('aria-current', 'page'\)/, 'docs active document is announced');
  assert.match(docsStore, /link\.classList\.toggle\('is-active', active\)/, 'docs active document is styled');
  const docsCss = read('modules/_core/documentation/style.css');
  assert.match(docsCss, /\.docs-link\.is-active/, 'docs active style exists');
  assert.match(docsCss, /max-width: 78ch/, 'docs prose has a readable measure');

  const approvalsStore = read('modules/_core/approvals/store.ts');
  assert.match(approvalsStore, /approvals-empty-icon/, 'Approvals empty state has an icon');
  assert.match(approvalsStore, /'task_alt'/, 'Approvals empty state uses the task_alt icon');
  const approvalsCss = read('modules/_core/approvals/style.css');
  assert.match(approvalsCss, /\.approvals-root > \.panel-title/, 'Approvals heading is scoped and styled');
});

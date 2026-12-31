// Constellation OS 0.120.0 — dogfood fixes: visible Spaces dialogs, Desktop
// Customize clearance, citizen outside modals/Agent route with edge handle,
// Spaces toolbar clearance, Settings scroll reset, Files deep links.
import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';

const HABITAT = path.resolve(__dirname, '..', '..', '..');
const read = (rel: string): string => fs.readFileSync(path.join(HABITAT, rel), 'utf8');

test('0.120.0 Spaces primary actions use the shared in-app dialogs', () => {
  const dialog = read('modules/_core/spaces/space-dialog.ts');
  const panel = read('modules/_core/spaces/panel.ts');
  const newSpace = read('modules/_core/spaces/new-space.ts');
  const store = read('modules/_core/spaces/store.ts');
  const css = read('modules/_core/spaces/style.css');

  assert.match(dialog, /export function openCreateSpaceDialog/);
  assert.match(dialog, /export function openImportSpaceDialog/);
  assert.match(dialog, /export function openNoteWidgetDialog/);
  assert.match(dialog, /aria-modal/);
  assert.match(dialog, /fileInput\.type = 'file'/);
  assert.match(dialog, /role', 'dialog'/);

  for (const src of [panel, newSpace, store]) assert.doesNotMatch(src, /window\.prompt\s*\(/);
  assert.match(panel, /openCreateSpaceDialog/);
  assert.match(panel, /openImportSpaceDialog/);
  assert.match(newSpace, /openCreateSpaceDialog/);
  assert.match(newSpace, /el\.matches\('button'\) \? el : el\.querySelector\('button'\)/);
  assert.match(store, /openNoteWidgetDialog/);
  assert.doesNotMatch(panel, /type="file"/);
  assert.doesNotMatch(panel, /fileInput\.click\s*\(/);

  assert.match(css, /\.spaces-dialog-back\s*\{[^}]*position:\s*fixed/);
  assert.match(css, /\.spaces-dialog-textarea\s*\{/);
});

test('0.120.0 Spaces toolbar is in flow and overview Open dismisses before navigation', () => {
  const css = read('modules/_core/spaces/style.css');
  const store = read('modules/_core/spaces/store.ts');

  const toolbar = css.slice(css.indexOf('.spaces-toolbar {'), css.indexOf('.spaces-toolbar {') + 360);
  assert.match(toolbar, /position:\s*relative/);
  assert.match(toolbar, /flex:\s*0 0 auto/);
  assert.doesNotMatch(toolbar, /position:\s*absolute/);

  assert.match(css, /\.spaces-canvas,[\s\S]*height:\s*auto/);
  // Overview card Open navigates directly (no pre-navigation toggle), and
  // the restored deep link writes the space/mode back into the hash.
  const openHandler = store.slice(store.indexOf("open.addEventListener('click'") - 40, store.indexOf("open.addEventListener('click'") + 220);
  assert.doesNotMatch(openHandler, /overviewOpen\s*=\s*false/);
  assert.match(openHandler, /location\.hash = `#\/m\/_core\/spaces\?space=\$\{sp\.id\}`/);
  assert.match(store, /current = await applyDeepLink\(res\.space\)[\s\S]{0,320}updateHash\(\)/);
  assert.match(store, /A bare #\/m\/_core\/spaces[\s\S]{0,180}updateHash\(\)/);
});

test('0.120.0 Desktop Customize clears the Open-app pill in edit mode', () => {
  const css = read('modules/_core/dashboard/style.css');
  assert.match(css, /\.dash-tile\s*\{[^}]*min-width:\s*0/);
  assert.match(css, /\.dash-tile\s*\{[^}]*position:\s*relative/);
  assert.match(css, /\.dash-editing \.dash-open-app\s*\{\s*display:\s*none;/);
});

test('0.120.0 Settings resets pane scroll and keeps sticky chrome below the menu bar', () => {
  const store = read('modules/_core/settings/store.ts');
  const css = read('modules/_core/settings/style.css');
  const sel = store.slice(store.indexOf('const selectPage'), store.indexOf('const selectPage') + 520);
  assert.match(sel, /window\.scrollTo\(0,\s*0\)/);
  assert.match(css, /\.settings-identity[\s\S]*position:\s*sticky;\s*top:\s*calc\(var\(--os-bar-height,\s*38px\) \+ 0\.75rem\)/);
  assert.match(css, /\.settings-sidebar[\s\S]*position:\s*sticky;\s*top:\s*calc\(var\(--os-bar-height,\s*38px\) \+ 0\.75rem\)/);
  assert.match(css, /\.settings-root\s*\{[^}]*padding-bottom:/);
});

test('0.120.0 Files folder navigation is URL-backed with a visible hint', () => {
  const store = read('modules/_core/file-explorer/store.ts');
  const view = read('modules/_core/file-explorer/view.html');
  const css = read('modules/_core/file-explorer/style.css');

  assert.match(store, /function folderFromHash/);
  assert.match(store, /function folderHash/);
  assert.match(store, /function syncFolderHash/);
  assert.match(store, /history\.pushState/);
  assert.match(store, /history\.replaceState/);
  assert.match(store, /addEventListener\('popstate', onPop\)/);
  assert.match(store, /removeEventListener\('popstate', onPop\)/);
  assert.match(store, /folderFromHash\(\) \?\? 'L2'/);
  assert.match(view, /class="files-hint"/);
  assert.match(view, /Double-click a folder to open it/);
  assert.match(css, /\.files-hint\s*\{/);
  assert.match(store, /row\.title = e\.dir \? 'Double-click to open folder'/);
});

test('0.120.0 citizen hides on modals and the Agent route, and keeps an edge handle', () => {
  const citizen = read('modules/_core/agent/citizen.ts');
  const agentCss = read('modules/_core/agent/style.css');
  const citizenHtml = read('modules/_core/agent/citizen.html');

  // Modal + route suppression is timer-based (rAF stops in background tabs).
  assert.match(citizen, /const MODAL_SELECTOR = \[/);
  for (const selector of [
    '.spaces-dialog-back',
    '.files-dialog-back:not([hidden])',
    '.topbar-about-overlay',
    '.host-confirm-overlay',
    '.os-dock-more-panel:not([hidden])',
    '.os-dock-customize-panel:not([hidden])',
    '.spaces-overview:not([hidden])',
    'dialog[open]',
  ]) assert.ok(citizen.includes(selector), `missing modal selector ${selector}`);
  assert.match(citizen, /window\.setTimeout\(\(\) => \{ modalTimer = null; syncSuppressed\(\); \}, 0\)/);
  assert.match(citizen, /is-citizen-suppressed/);
  assert.match(citizen, /is-citizen-agent-route/);
  assert.ok(citizen.includes('/^#\\/m\\/_core\\/agent'));
  assert.ok(citizen.includes('/^#\\/m\\//'));

  // Edge-hang stays an opt-in feature with clearer affordances.
  assert.match(citizen, /const EDGE_SNAP = 24;/);
  assert.match(citizen, /const FLICK_DIST = 64;/);
  assert.match(citizen, /citizen-edge-handle/);
  assert.match(citizen, /previewHidden\?: boolean/);
  assert.match(citizen, /p\.previewHidden = true/);
  assert.match(citizen, /restoredFromHiddenByPointer/);
  assert.match(citizen, /host\.shell\.chrome\(\)\.top/);
  assert.match(citizen, /setTimeout\(\(\) => \{ suppressClick = false; \}, 300\)/);

  assert.match(agentCss, /\.citizen-edge-handle\s*\{/);
  assert.match(agentCss, /\.citizen-root\.is-citizen-suppressed/);
  assert.match(agentCss, /\.citizen-root\.is-citizen-agent-route/);
  assert.match(agentCss, /\.citizen-avatar:focus-visible\s*\{[^}]*border-radius:\s*50%/);
  assert.match(citizenHtml, /@keyframes citizen-edge-pulse/);
  assert.match(citizenHtml, /width:\s*5px/);
});

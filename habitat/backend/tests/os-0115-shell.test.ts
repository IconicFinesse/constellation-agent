// 0.115.0 shell polish (OS-1, OS-3, OS-4, OS-5, OS-6, OS-7) source-contract
// tests. The window stores compile in the browser build; these assert the
// wiring, schema migration, accessible names, responsive rules and tokens
// that the changes depend on.
import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseYaml } from '../src/yaml';
import { validateManifest } from '../src/modules';

const ROOT = path.resolve(__dirname, '..', '..', '..');
const core = (name: string): string => path.join(ROOT, 'modules', '_core', name);
const read = (p: string): string => fs.readFileSync(p, 'utf8');

test('OS-1: Dock defaults pin seven apps, offers More for every unpinned launcher app, and migrates v1 pins to v2', () => {
  const store = read(path.join(core('dock'), 'store.ts'));
  const html = read(path.join(core('dock'), 'ext', 'html', 'dock-bar', 'dock.html'));
  const css = read(path.join(core('dock'), 'style.css'));
  assert.match(store, /export const DEFAULT_DOCK_PINS = \[(?:[^\]]*'_core\/spaces')(?:[^\]]*'_core\/agent')(?:[^\]]*'_core\/file-explorer')(?:[^\]]*'_core\/documentation')(?:[^\]]*'_core\/time-travel')(?:[^\]]*'_core\/approvals')(?:[^\]]*'_core\/settings')[^\]]*\]/s);
  assert.match(store, /interface DockPrefs \{ version: 2; pins: string\[\] \}/);
  // v1 migration keeps non-empty pins, defaults untouched v1, and persists v2.
  assert.match(store, /obj\.version === 1/);
  assert.match(store, /pins\.length \? pins : \[\.\.\.DEFAULT_DOCK_PINS\]/);
  assert.match(store, /obj\.version !== 2/);
  assert.match(store, /const migrated = typeof raw === 'object' && raw !== null/);
  assert.match(store, /await host\.storage\.set\(PREFS_KEY, prefs\)/);
  // Only pinned apps go into the strip; unpinned go to More.
  assert.match(store, /const pinned = ordered\.filter\(\(entry\) => entry\.pinned\)/);
  assert.match(store, /const unpinned = orderedApps\(\)\.filter\(\(entry\) => !entry\.pinned\)/);
  assert.match(store, /moreBtn\.hidden = unpinned\.length === 0/);
  assert.match(store, /aria-label', unpinned\.length \? `More applications \(\$\{unpinned\.length\}\)`/);
  assert.match(store, /moreBtn\.setAttribute\('aria-current', 'page'\)/);
  assert.match(store, /const togglePin = async/);
  assert.match(store, /prefs = \{ version: 2, pins: prefs\.pins \}/);
  assert.match(store, /const movePin = async/);
  assert.match(store, /prefs = \{ version: 2, pins: next \}/);
  assert.match(store, /toggle\.setAttribute\('aria-pressed', pinned \? 'true' : 'false'\)/);
  // Dock HTML exposes More popover and a short fitting placeholder.
  assert.match(html, /class="os-dock-more-toggle"[^>]*aria-expanded="false"[^>]*aria-controls="os-dock-more-panel"/);
  assert.match(html, /class="os-dock-more-panel" id="os-dock-more-panel" role="dialog" aria-label="More applications" hidden/);
  assert.match(html, /placeholder="Search apps, settings…"/);
  // Default desktop labels fit: wider item max, labels hidden below 980.
  assert.match(css, /\.os-dock-item \{[^}]*flex: 0 0 auto[^}]*max-width: 92px/);
  assert.match(css, /@media \(max-width: 980px\) \{\s*\.os-dock-item-label, \.os-dock-more-toggle span \{ display: none; \}/);
  assert.match(css, /\.os-dock-more-panel \{ position: absolute;[^}]*max-height: min\(30rem, 60vh\); overflow-y: auto/);
});

test('OS-3: Browser is no longer a launcher tile on the web but its route/app stays declared', () => {
  const manifest = validateManifest(parseYaml(read(path.join(core('browser'), 'module.yaml'))), 'browser');
  assert.equal(manifest.shell.application, true);
  assert.equal(manifest.shell.launcher, false);
  assert.equal(manifest.view, 'view.html');
  assert.ok(fs.existsSync(path.join(core('browser'), 'view.html')));
});

test('OS-4: Admin tabs have accessible names, tab semantics, tabpanel, and keyboard navigation', () => {
  const store = read(path.join(core('admin'), 'store.ts'));
  const view = read(path.join(core('admin'), 'view.html'));
  assert.match(view, /id="admin-tabs" role="tablist" aria-label="Admin sections"/);
  assert.match(view, /id="admin-body" role="tabpanel" tabindex="0"/);
  assert.match(store, /tabsEl\.setAttribute\('role', 'tablist'\)/);
  assert.match(store, /b\.setAttribute\('role', 'tab'\)/);
  assert.match(store, /b\.setAttribute\('aria-label', t\.id\)/);
  assert.match(store, /b\.title = t\.id/);
  assert.match(store, /b\.setAttribute\('aria-controls', 'admin-body'\)/);
  assert.match(store, /b\.id = `admin-tab-\$\{t\.id\.toLowerCase\(\)\}`/);
  assert.match(store, /b\.setAttribute\('aria-selected', active \? 'true' : 'false'\)/);
  assert.match(store, /b\.tabIndex = active \? 0 : -1/);
  assert.match(store, /body\.setAttribute\('aria-labelledby', `admin-tab-\$\{tab\.toLowerCase\(\)\}`\)/);
  assert.match(store, /ev\.key === 'ArrowRight'/);
  assert.match(store, /ev\.key === 'ArrowLeft'/);
  assert.match(store, /ev\.key === 'Home'/);
  assert.match(store, /ev\.key === 'End'/);
  assert.match(store, /\.focus\(\)/);
});

test('OS-5: shell measures the Dock and reserves Dock + composer clearance', () => {
  const main = read(path.join(ROOT, 'window', 'src', 'main.ts'));
  const css = read(path.join(ROOT, 'window', 'style.css'));
  assert.match(css, /--os-citizen-clearance: 64px/);
  assert.match(css, /--os-dock-clearance: calc\(env\(safe-area-inset-bottom\) \+ 150px\)/);
  assert.match(css, /--os-dock-clearance: calc\(env\(safe-area-inset-bottom\) \+ 192px\)/);
  assert.match(main, /new ResizeObserver\(dockResizeHandler\)/);
  assert.match(main, /dockObserver\.observe\(dockHost\)/);
  assert.match(main, /const dockInset = Math\.max\(0, Math\.ceil\(window\.innerHeight - rect\.top\)\)/);
  assert.match(main, /rootStyle\.setProperty\('--os-dock-height'/);
  assert.match(main, /rootStyle\.setProperty\('--os-dock-clearance', `\$\{dockInset \+ 10 \+ Math\.ceil\(citizen\)\}px`\)/);
  assert.match(main, /getPropertyValue\('--os-citizen-clearance'\)/);
  assert.match(main, /dockObserver\?\.disconnect\(\)/);
  assert.match(main, /removeEventListener\('resize', dockResizeHandler\)/);
  // Composition can mount CSS after the observer is created; settle explicitly.
  assert.match(main, /composeInto\(dockHost as HTMLElement\)\.then\(\(\) => \{/);
  assert.match(main, /window\.requestAnimationFrame\(\(\) => dockResizeHandler\?\.\(\)\)/);
  assert.match(main, /window\.setTimeout\(\(\) => dockResizeHandler\?\.\(\), 250\)/);
  assert.match(main, /document\.fonts\?\.ready\.then\(\(\) => dockResizeHandler\?\.\(\)\)/);
  assert.match(main, /await renderRoute\(\);\s*dockResizeHandler\?\.\(\);/);
});

test('OS-6: Settings navigation wraps at narrow widths instead of clipping', () => {
  const css = read(path.join(core('settings'), 'style.css'));
  assert.match(css, /@media \(max-width: 800px\)[\s\S]*?\.settings-nav \{ flex-direction: row; flex-wrap: wrap; max-height: none; overflow: visible; padding-bottom: 0; gap: 4px; \}/);
  assert.match(css, /\.settings-nav-item \{ flex: 0 0 auto; width: auto; max-width: 100%; min-height: 34px; \}/);
});

test('OS-7: topbar frame links get active treatment and sync on route change', () => {
  const store = read(path.join(core('topbar'), 'store.ts'));
  const css = read(path.join(core('topbar'), 'style.css'));
  assert.match(store, /const syncFrameLinks = \(\): void =>/);
  assert.match(store, /a\.setAttribute\('aria-current', 'page'\)/);
  assert.match(store, /a\.removeAttribute\('aria-current'\)/);
  assert.match(store, /href\.endsWith\(`\/\$\{activeApp\.id\}`\)/);
  assert.match(store, /window\.addEventListener\('hashchange', onHashChange\)/);
  assert.match(store, /const onHashChange = \(\): void => \{ closeAll\(\); syncFrameLinks\(\); \}/);
  assert.match(store, /window\.requestAnimationFrame\(syncFrameLinks\)/);
  assert.match(css, /\.topbar \.frame-link\[aria-current="page"\] \{ background: var\(--os-active-bg\); outline: 1px solid var\(--color-accent-primary-soft\); outline-offset: -1px; font-weight: 650; \}/);
  assert.match(css, /\.topbar \.frame-link:hover \{ background: var\(--os-hover-bg\); \}/);
});

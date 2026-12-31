// Layout fill (0.121.1): the shell publishes the measured top-bar bottom and
// Dock top edge, the Desktop spans exactly between the two bars at full window
// width, and the Files list flexes into its content box instead of a 70vh cap.
import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'fs';
import * as path from 'path';

const HABITAT = path.resolve(__dirname, '..', '..', '..');
const read = (rel: string) => fs.readFileSync(path.join(HABITAT, rel), 'utf8');

/** First declaration block for a plain selector (exact start, non-nested). */
function ruleBody(css: string, selector: string): string {
  const start = css.indexOf(`${selector} {`);
  assert.ok(start >= 0, `selector ${selector} must exist`);
  const end = css.indexOf('}', start);
  return css.slice(start, end + 1);
}

test('shell publishes measured bar and dock insets alongside the clearance tokens', () => {
  const main = read('window/src/main.ts');
  const css = read('window/style.css');
  assert.match(main, /const barRect = header\.getBoundingClientRect\(\)/);
  assert.match(main, /rootStyle\.setProperty\('--os-bar-inset', `\$\{barInset\}px`\)/);
  assert.match(main, /rootStyle\.removeProperty\('--os-bar-inset'\)/);
  assert.match(main, /rootStyle\.setProperty\('--os-dock-inset', `\$\{dockInset\}px`\)/);
  assert.match(main, /rootStyle\.removeProperty\('--os-dock-inset'\)/);
  // The Dock observer also watches the top bar so a bar height change moves the tokens.
  assert.match(main, /dockObserver\.observe\(header as HTMLElement\)/);
  // The composer-inclusive clearance contract is unchanged for scrolling pages.
  assert.match(main, /rootStyle\.setProperty\('--os-dock-clearance', `\$\{dockInset \+ 10 \+ Math\.ceil\(citizen\)\}px`\)/);
  assert.match(css, /--os-dock-clearance: calc\(env\(safe-area-inset-bottom\) \+ 150px\)/);
  assert.match(css, /--os-bar-inset/);
  assert.match(css, /--os-dock-inset/);
});

test('Desktop fills the window width and spans bar bottom to dock top', () => {
  const css = read('modules/_core/dashboard/style.css');
  const root = ruleBody(css, '.dashboard-root');
  assert.match(root, /max-width: 100vw/);
  assert.match(
    root,
    /height: calc\(100dvh - var\(--os-bar-inset, var\(--router-shell-start-clearance\)\) - var\(--os-dock-inset, var\(--os-dock-clearance, 0px\)\)\)/,
  );
  assert.match(
    root,
    /margin-top: calc\(var\(--os-bar-inset, var\(--router-shell-start-clearance\)\) - var\(--router-shell-start-clearance\)\)/,
  );
  assert.match(
    root,
    /margin-bottom: calc\(var\(--os-dock-inset, var\(--os-dock-clearance, 0px\)\) - var\(--os-dock-clearance, 0px\)\)/,
  );
  // The grid stays the internal scroller.
  const grid = ruleBody(css, '.dash-grid');
  assert.match(grid, /overflow-y: auto/);
});

test('Files fills down to the Dock top and scrolls inside the list', () => {
  const css = read('modules/_core/file-explorer/style.css');
  const root = ruleBody(css, '.files-root');
  assert.match(root, /height: calc\(100dvh - var\(--router-shell-start-clearance\) - var\(--os-dock-inset, var\(--os-dock-clearance, 0px\)\)\)/);
  assert.match(root, /margin-bottom: calc\(var\(--os-dock-inset, var\(--os-dock-clearance, 0px\)\) - var\(--os-dock-clearance, 0px\)\)/);
  assert.match(root, /min-height: 0/);
  const list = ruleBody(css, '.files-list');
  assert.match(list, /flex: 1 1 auto/);
  assert.match(list, /min-height: 0/);
  assert.match(list, /overflow: auto/);
  assert.ok(!/max-height:\s*70vh/.test(css), 'the fixed 70vh list cap is retired');
});

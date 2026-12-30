// Constellation OS Item 6 — accessibility, responsive, reduced-motion and
// shell-resilience source contracts. Reads the shipped window/module CSS,
// HTML and main.ts from the habitat root; no browser required.
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

const HABITAT = path.resolve(__dirname, '..', '..', '..');
const read = (rel: string): string => fs.readFileSync(path.join(HABITAT, rel), 'utf8');

const WINDOW_CSS = read('window/style.css');
const WINDOW_MAIN = read('window/src/main.ts');
const WINDOW_HTML = read('window/index.html');
const MODULE_CSS: Record<string, string> = {
  topbar: read('modules/_core/topbar/style.css'),
  dock: read('modules/_core/dock/style.css'),
  dashboard: read('modules/_core/dashboard/style.css'),
  settings: read('modules/_core/settings/style.css'),
  spaces: read('modules/_core/spaces/style.css'),
  agent: read('modules/_core/agent/style.css'),
  reference: read('modules/_core/reference/style.css'),
};
const SPACES_STORE = read('modules/_core/spaces/store.ts');
const AGENT_STORE = read('modules/_core/agent/store.ts');

function mediaBlock(css: string, query: string): string {
  const start = css.indexOf(query);
  assert.notEqual(start, -1, `missing ${query}`);
  const open = css.indexOf('{', start);
  assert.notEqual(open, -1, `missing block for ${query}`);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}') {
      depth--;
      if (depth === 0) return css.slice(open + 1, i);
    }
  }
  throw new Error(`unclosed block for ${query}`);
}

function maxWidthBreakpoints(css: string): number[] {
  return [...css.matchAll(/@media\s*\(\s*max-width:\s*(\d+)px\s*\)/g)].map((m) => Number(m[1]));
}

test('Item 6 focus visibility: global --os-focus-ring rule and per-surface focus-visible rings', () => {
  assert.match(WINDOW_CSS, /:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--color-accent-primary\)/);
  assert.ok(
    WINDOW_CSS.includes(':where(button, a, input, select, textarea, [tabindex]:not([tabindex="-1"]), [role="button"], summary):focus-visible'),
    'global interactive focus-visible selector exists',
  );
  assert.match(WINDOW_CSS, /\[tabindex\]:not\(\[tabindex="-1"\]\), \[role="button"\], summary\):focus-visible\s*\{[^}]*--os-focus-ring/);
  // The shadowless-glass reset must not erase the focus token: focus-visible
  // and the two focus-within search shells re-assert it with !important.
  assert.match(WINDOW_CSS, /body :where\(\*\):focus-visible[^}]*var\(--os-focus-ring\) !important/);
  assert.match(WINDOW_CSS, /body :where\(\.os-dock-search, \.settings-search\):focus-within[^}]*var\(--os-focus-ring\) !important/);
  assert.match(WINDOW_CSS, /\.router-stage:focus, \.router-stage:focus-visible\s*\{[^}]*outline:\s*none/);

  for (const [name, css] of Object.entries(MODULE_CSS)) {
    assert.match(css, /:focus-visible/, `${name} has focus-visible rules`);
    assert.match(css, /var\(--os-focus-ring\)/, `${name} uses the shared focus ring token`);
  }

  // Keyboard-reachable controls across each surface carry visible focus.
  assert.match(MODULE_CSS.topbar, /\.topbar-wordmark:focus-visible/);
  assert.match(MODULE_CSS.topbar, /\.topbar-apps-toggle:focus-visible/);
  assert.match(MODULE_CSS.topbar, /\.topbar-command-item:focus-visible/);
  assert.match(MODULE_CSS.topbar, /\.topbar-app-link:focus-visible/);
  assert.match(MODULE_CSS.topbar, /\.topbar-about-close:focus-visible/);
  assert.match(MODULE_CSS.dock, /\.os-dock-item:focus-visible/);
  assert.match(MODULE_CSS.dock, /\.os-dock-result:focus-visible/);
  assert.match(MODULE_CSS.dock, /\.os-dock-customize-toggle:focus-visible/);
  assert.match(MODULE_CSS.dock, /\.os-dock-customize-btn:focus-visible/);
  assert.match(MODULE_CSS.settings, /\.settings-nav-item:focus-visible/);
  assert.match(MODULE_CSS.settings, /\.settings-btn:focus-visible/);
  assert.match(MODULE_CSS.settings, /\.settings-input:focus-visible/);
  assert.match(MODULE_CSS.settings, /\.settings-textarea:focus-visible/);
  assert.match(MODULE_CSS.spaces, /\.spaces-toolbar-btn:focus-visible/);
  assert.match(MODULE_CSS.spaces, /\.spaces-widget-control-button:focus-visible/);
  assert.match(MODULE_CSS.spaces, /\.spaces-header-btn:focus-visible/);
  assert.match(MODULE_CSS.spaces, /\.spaces-config-apply:focus-visible/);
  assert.match(MODULE_CSS.spaces, /\.dashboard-space-card-open:focus-visible/);
  assert.match(MODULE_CSS.dashboard, /\.dash-tool-btn:focus-visible/);
  assert.match(MODULE_CSS.dashboard, /\.dash-picker-item:focus-visible/);
  assert.match(MODULE_CSS.dashboard, /\.dash-config-field input:focus-visible/);
  assert.match(MODULE_CSS.agent, /\.composer-icon-btn:focus-visible/);
  assert.match(MODULE_CSS.agent, /\.assistant-message-action:focus-visible/);
  assert.match(MODULE_CSS.agent, /\.citizen-avatar:focus-visible/);
  assert.match(MODULE_CSS.agent, /\.agent-context-action:focus-visible/);
  assert.match(MODULE_CSS.reference, /\.reference-button:focus-visible/);
  assert.match(MODULE_CSS.reference, /\.reference-input:focus-visible/);

  // Keyboard focus reveals message actions that hover used to own.
  assert.match(MODULE_CSS.agent, /\.message-row:focus-within \.assistant-message-actions\s*\{[^}]*opacity:\s*1/);
});

test('Item 6 reduced motion: every shell surface disables animations and transitions', () => {
  const sheets: Record<string, string> = { window: WINDOW_CSS, ...MODULE_CSS };
  for (const [name, css] of Object.entries(sheets)) {
    assert.ok(css.includes('@media (prefers-reduced-motion: reduce)'), `${name} declares a reduced-motion block`);
    const block = mediaBlock(css, '@media (prefers-reduced-motion: reduce)');
    assert.match(block, /animation:\s*none/, `${name} turns off animations under reduced motion`);
    assert.match(block, /transition:\s*none/, `${name} turns off transitions under reduced motion`);
  }
  assert.match(WINDOW_CSS, /\.space-toast\s*\{[^}]*animation:\s*none/);
  assert.match(MODULE_CSS.spaces, /\.spaces-empty-headline/);
  assert.match(MODULE_CSS.agent, /\.agent-ctx-panel[^}]*transition:\s*none/);
  assert.match(MODULE_CSS.topbar, /\.topbar-command-item[^}]*transition:\s*none/);
  assert.match(MODULE_CSS.dock, /\.os-dock-item[^}]*transition:\s*none/);
  assert.match(MODULE_CSS.settings, /\.settings-nav-item[^}]*transition:\s*none/);
  assert.match(MODULE_CSS.dashboard, /\.dash-tool-btn[^}]*transition:\s*none/);
});

test('Item 6 small-screen coverage: <=480px breakpoints cover 390px and roots guard overflow', () => {
  const sheets: Record<string, string> = { window: WINDOW_CSS, ...MODULE_CSS };
  for (const [name, css] of Object.entries(sheets)) {
    const breaks = maxWidthBreakpoints(css);
    assert.ok(breaks.length > 0, `${name} has max-width media queries`);
    assert.ok(breaks.some((px) => px <= 480), `${name} has a breakpoint at or below 480px so 390px is covered`);
  }
  assert.match(WINDOW_CSS, /\.router-stage\s*\{[^}]*overflow-x:\s*clip/);
  assert.match(WINDOW_CSS, /\.router-stage-inner\s*\{[^}]*width:\s*min\(100%,\s*84rem\)/);
  assert.match(WINDOW_CSS, /\.module-stage\s*\{[^}]*min-width:\s*0/);
  assert.match(WINDOW_CSS, /@media \(max-width: 480px\)[\s\S]*?\.signin\s*\{[^}]*margin:\s*8vh 12px/);
  assert.match(MODULE_CSS.topbar, /@media \(max-width: 480px\)[\s\S]*?\.topbar\s*\{[^}]*overflow-x:\s*auto/);
  assert.match(MODULE_CSS.topbar, /\.topbar-status\s*\{[^}]*min-width:\s*0/);
  assert.match(MODULE_CSS.dock, /\.os-dock\s*\{[^}]*max-width:\s*100%/);
  assert.match(MODULE_CSS.dock, /@media \(max-width: 480px\)[\s\S]*?\.os-dock-search\s*\{[^}]*min-width:\s*0/);
  assert.match(MODULE_CSS.settings, /\.settings-layout\s*\{[^}]*minmax\(0,\s*1fr\)/);
  assert.match(MODULE_CSS.settings, /@media \(max-width: 480px\)[\s\S]*?\.settings-content\s*\{[^}]*padding:\s*10px/);
  assert.match(MODULE_CSS.spaces, /\.spaces-view-root\s*\{[^}]*max-width:\s*100vw/);
  assert.match(MODULE_CSS.spaces, /@media \(max-width: 480px\)[\s\S]*?\.spaces-overview-grid\s*\{[^}]*minmax\(0,\s*1fr\)/);
  assert.match(MODULE_CSS.agent, /@media \(max-width: 480px\)[\s\S]*?\.citizen-panel\s*\{[^}]*max-width:\s*calc\(100vw - 16px\)/);
  assert.match(MODULE_CSS.dashboard, /@media \(max-width: 480px\)[\s\S]*?\.dashboard-root\s*\{[^}]*padding:\s*10px 8px 8px/);
  assert.match(MODULE_CSS.reference, /@media \(max-width: 480px\)[\s\S]*?\.reference-button\s*\{[^}]*width:\s*100%/);
});

test('Item 6 shell honesty: no dead floating-window controls or .shell-window chrome', () => {
  const files = [
    'window/style.css', 'window/index.html', 'window/src/main.ts', 'window/src/host.ts', 'window/src/api.ts',
    'modules/_core/topbar/style.css', 'modules/_core/dock/style.css', 'modules/_core/dashboard/style.css',
    'modules/_core/settings/style.css', 'modules/_core/spaces/style.css', 'modules/_core/agent/style.css',
    'modules/_core/reference/style.css',
  ];
  for (const rel of files) {
    const text = read(rel);
    assert.doesNotMatch(text, /window-(minimize|maximize|close)\b/, `${rel} has no dead window control`);
    assert.doesNotMatch(text, /floating[-_ ]?window/i, `${rel} has no floating-window persistence or mode`);
    assert.doesNotMatch(text, /\.shell-window\b/, `${rel} has no .shell-window chrome`);
  }
  const fragments = [
    'modules/_core/topbar/ext/html/shell-bar/topbar.html',
    'modules/_core/dock/ext/html/dock-bar/dock.html',
    'modules/_core/dashboard/view.html',
    'modules/_core/settings/view.html',
    'modules/_core/spaces/view.html',
    'modules/_core/agent/view.html',
    'modules/_core/agent/citizen.html',
  ].map((rel) => read(rel)).join('\n');
  assert.doesNotMatch(fragments, /window-(minimize|maximize|close)\b/);
  assert.doesNotMatch(fragments, /class="[^"]*shell-window/);
});

test('Item 6 skip link: first focusable target moves focus to the active app main region', () => {
  assert.match(WINDOW_HTML, /<a class="skip-to-main" href="#main-content">Skip to main content<\/a>/);
  const skipPos = WINDOW_HTML.indexOf('class="skip-to-main"');
  const appPos = WINDOW_HTML.indexOf('<div id="app">');
  assert.ok(skipPos > 0 && appPos > skipPos, 'skip link precedes #app as the first focusable target');

  assert.match(WINDOW_MAIN, /stage\.id = 'main-content'/);
  assert.match(WINDOW_MAIN, /stage\.tabIndex = -1/);
  assert.match(
    WINDOW_MAIN,
    /const moduleStage = el\('div', 'module-stage'\)[\s\S]*?inner\.appendChild\(moduleStage\)[\s\S]*?stage\.appendChild\(inner\)/,
    'main-content wraps the active module stage',
  );
  assert.match(WINDOW_MAIN, /skipLink\.onclick = \(ev\) => \{[\s\S]*?ev\.preventDefault\(\);[\s\S]*?stage\.focus\(\);/);
  assert.match(WINDOW_MAIN, /skipLink\.hidden = true/);
  assert.match(WINDOW_MAIN, /skipLink\.hidden = false/);
  assert.match(WINDOW_CSS, /\.skip-to-main:focus\s*\{[^}]*transform:\s*translateY\(0\)/);
});

test('Item 6 resilience: cards, panes and failed surfaces wrap/scroll instead of widening the shell', () => {
  assert.match(WINDOW_CSS, /\.module-stage > \*\s*\{[^}]*min-width:\s*0;\s*max-width:\s*100%/);
  assert.match(WINDOW_CSS, /\.card, \.panel-card\s*\{[^}]*min-width:\s*0;\s*overflow-wrap:\s*anywhere/);
  assert.match(MODULE_CSS.dashboard, /\.dash-tile\s*\{[^}]*min-width:\s*0/);
  assert.match(MODULE_CSS.dashboard, /\.dash-tile > \*, \.dash-tile-body\s*\{[^}]*max-width:\s*100%/);
  assert.match(MODULE_CSS.dashboard, /\.dash-widget-failure, \.dash-placeholder, \.dash-empty\s*\{[^}]*overflow-wrap:\s*anywhere/);
  assert.match(MODULE_CSS.settings, /\.settings-content\s*\{[^}]*overflow-wrap:\s*anywhere/);
  assert.match(MODULE_CSS.settings, /\.settings-pane-host > \*, \.settings-module-body > \*\s*\{[^}]*min-width:\s*0/);
  assert.match(MODULE_CSS.settings, /\.settings-pane-host :where\(pre, table\)\s*\{[^}]*overflow-x:\s*auto/);
  assert.match(MODULE_CSS.spaces, /\.spaces-widget-render-target\s*\{[^}]*overflow-wrap:\s*anywhere/);
  assert.match(MODULE_CSS.spaces, /\.spaces-surface-error\s*\{[^}]*overflow-wrap:\s*anywhere/);
  assert.match(MODULE_CSS.spaces, /\.dashboard-space-card\s*\{[^}]*min-width:\s*0/);
  assert.match(MODULE_CSS.spaces, /\.spaces-pane-body\s*\{[^}]*overflow-wrap:\s*anywhere/);
  assert.match(MODULE_CSS.agent, /\.message-stack\s*\{[^}]*overflow-wrap:\s*anywhere/);
  assert.match(MODULE_CSS.agent, /\.agent-context-card\s*\{[^}]*min-width:\s*0/);
  assert.match(MODULE_CSS.reference, /\.reference-settings\s*\{[^}]*min-width:\s*0/);
});

test('Item 6 active/focused states are not color-only or ambiguous', () => {
  assert.match(MODULE_CSS.topbar, /\.topbar-app-link\[aria-current="page"\]\s*\{[^}]*border-left:/);
  assert.match(MODULE_CSS.topbar, /\.topbar-app-link\[aria-current="page"\] \.topbar-app-title\s*\{[^}]*font-weight:/);
  assert.match(MODULE_CSS.dock, /\.os-dock-item\.is-active::after\s*\{[^}]*content:\s*""/);
  assert.match(MODULE_CSS.dock, /\.os-dock-result\.is-selected\s*\{[^}]*outline:/);
  assert.match(MODULE_CSS.settings, /\.settings-nav-item\.is-active\s*\{[^}]*outline:/);
  assert.match(MODULE_CSS.settings, /\.settings-nav-item\.is-active \.settings-nav-title\s*\{[^}]*font-weight:\s*700/);
  assert.match(MODULE_CSS.spaces, /\.spaces-toolbar-btn\.is-active\s*\{[^}]*font-weight:\s*650/);
  assert.match(MODULE_CSS.spaces, /\.spaces-pane\.is-active\s*\{[^}]*outline:/);
  assert.match(MODULE_CSS.spaces, /\.spaces-focus-tab\.is-active\s*\{[^}]*font-weight:\s*650/);
  assert.match(MODULE_CSS.spaces, /\.spaces-widget-card\.is-active\s*\{[^}]*outline:/);
  assert.match(MODULE_CSS.agent, /\.command-row\.is-selected\s*\{[^}]*outline:/);
  assert.match(MODULE_CSS.dashboard, /\.dash-editing \.dash-tile-hidden\s*\{[^}]*outline-style:\s*dotted/);
});

test('OS polish keyboard canvas: widget cards move with Ctrl/Meta+Arrow and the resize handle resizes with arrows', () => {
  // Canvas card is focusable, labelled, and carries the documented move shortcut.
  assert.match(SPACES_STORE, /card\.tabIndex = 0;/);
  assert.match(SPACES_STORE, /card\.setAttribute\('role', 'group'\)/);
  assert.match(SPACES_STORE, /card\.setAttribute\('aria-roledescription', 'Space canvas widget'\)/);
  assert.match(SPACES_STORE, /card\.setAttribute\('aria-label', `\$\{surfaceTitle\(s\)\} widget\. Ctrl\+Arrow keys move it on the canvas\.`\)/);
  assert.match(SPACES_STORE, /card\.setAttribute\('aria-keyshortcuts', 'Control\+ArrowLeft Control\+ArrowRight Control\+ArrowUp Control\+ArrowDown'\)/);
  assert.match(SPACES_STORE, /card\.title = 'Move with Ctrl\+Arrow keys \(Meta\+Arrow on macOS\)'/);
  // Move handler requires Ctrl (or Meta on macOS), ignores Alt/Shift, prevents default and stops the global Alt+Arrow cycle.
  assert.match(SPACES_STORE, /if \(e\.target !== card\) return;\s*if \(!\(e\.ctrlKey \|\| e\.metaKey\) \|\| e\.altKey \|\| e\.shiftKey\) return;/);
  assert.match(SPACES_STORE, /card\.addEventListener\('keydown',[\s\S]*?e\.preventDefault\(\);\s*e\.stopPropagation\(\);\s*keyboardMove\(s\.instance, delta\.cols, delta\.rows\);/);
  // Move is one cell, bounded to grid limits, collision-checked, and persists through resolvedWith -> persistLayout.
  assert.match(SPACES_STORE, /if \(key === 'ArrowLeft'\) return \{ cols: -1, rows: 0 \};/);
  assert.match(SPACES_STORE, /if \(key === 'ArrowRight'\) return \{ cols: 1, rows: 0 \};/);
  assert.match(SPACES_STORE, /if \(key === 'ArrowUp'\) return \{ cols: 0, rows: -1 \};/);
  assert.match(SPACES_STORE, /if \(key === 'ArrowDown'\) return \{ cols: 0, rows: 1 \};/);
  assert.match(SPACES_STORE, /col: clamp\(target\.pos\.col \+ dCol, GRID_COORD_MIN, GRID_COORD_MAX\),\s*row: clamp\(target\.pos\.row \+ dRow, GRID_COORD_MIN, GRID_COORD_MAX\),/);
  assert.match(SPACES_STORE, /function placementCellFree\([\s\S]*?pos\.col \+ size\.cols - 1 > GRID_COORD_MAX \|\| pos\.row \+ size\.rows - 1 > GRID_COORD_MAX[\s\S]*?if \(!\(right < op\.col \|\| pos\.col > oRight \|\| bottom < op\.row \|\| pos\.row > oBottom\)\) return false;/);
  assert.match(SPACES_STORE, /if \(!placementCellFree\(wid, candidate, target\.size\)\) return false;\s*const out = resolvedWith\(\{ anchorWidgetId: wid, anchorPosition: candidate \}\);/);
  assert.match(SPACES_STORE, /void persistLayout\(out, \{ \.\.\.sizeTokens \}\);/);
  assert.match(SPACES_STORE, /host\.api\.post\(`\/api\/spaces\/\$\{space\.id\}\/layout`, \{ layout: record \}\)/);

  // Resize control is a real button (no nested interactive wrapper) with a name and arrow keys.
  assert.match(SPACES_STORE, /const handle = document\.createElement\('button'\);\s*handle\.type = 'button';\s*handle\.className = 'spaces-widget-resize-handle';/);
  assert.match(SPACES_STORE, /handle\.setAttribute\('aria-label', `Resize \$\{surfaceTitle\(s\)\}: Left and Right change width, Up and Down change height`\);/);
  assert.match(SPACES_STORE, /handle\.setAttribute\('aria-keyshortcuts', 'ArrowLeft ArrowRight ArrowUp ArrowDown'\);/);
  assert.match(SPACES_STORE, /handle\.addEventListener\('keydown',[\s\S]*?e\.preventDefault\(\);\s*e\.stopPropagation\(\);\s*keyboardResize\(s\.instance, delta\.cols, delta\.rows\);/);
  assert.match(SPACES_STORE, /cols: clamp\(currentSize\.cols \+ dCols, 1, MAX_WIDGET_COLS\),\s*rows: clamp\(currentSize\.rows \+ dRows, 1, MAX_WIDGET_ROWS\),/);
  assert.match(SPACES_STORE, /const currentSize = normalizeWidgetSize\(target\.size\);/);
  assert.match(SPACES_STORE, /if \(layout\?\.minimizedMap\[wid\]\) return false;/);
  assert.match(SPACES_STORE, /if \(!placementCellFree\(wid, target\.pos, next\)\) return false;\s*const tokens = \{ \.\.\.sizeTokens, \[wid\]: sizeToToken\(next\) \};\s*const out = resolvedWith\(\{ anchorWidgetId: wid, anchorPosition: target\.pos, anchorSize: next \}\);\s*void persistLayout\(out, tokens\);/);
  // Keyboard equivalents are Canvas only and pointer move/resize behavior is untouched.
  assert.match(SPACES_STORE, /if \(effectiveMode\(\) !== 'canvas'\) return null;/);
  assert.match(SPACES_STORE, /beginMove\(s\.instance, card, down\);/);
  assert.match(SPACES_STORE, /beginResize\(s\.instance, card, down\);/);
  assert.match(SPACES_STORE, /const out = resolvedWith\(\{ anchorWidgetId: wid, anchorPosition: target \}\);\s*void persistLayout\(out, \{ \.\.\.sizeTokens \}\);/);
  assert.match(SPACES_STORE, /const out = resolvedWith\(\{ anchorWidgetId: wid, anchorSize: size \}\);\s*void persistLayout\(out, tokens\);/);

  // New focusable card and resize handle both show the shared focus ring; reduced motion still disables card transitions.
  assert.match(MODULE_CSS.spaces, /\.spaces-widget-card:focus-visible\s*\{[^}]*outline:\s*none;\s*box-shadow:\s*var\(--os-focus-ring\)/);
  assert.match(MODULE_CSS.spaces, /\.spaces-widget-resize-handle:focus-visible\s*\{[^}]*box-shadow:\s*var\(--os-focus-ring\)/);
  assert.match(MODULE_CSS.spaces, /\.spaces-widget-resize-handle\s*\{[^}]*appearance:\s*none;\s*border:\s*0;\s*padding:\s*0/);
  const spacesReduced = mediaBlock(MODULE_CSS.spaces, '@media (prefers-reduced-motion: reduce)');
  assert.match(spacesReduced, /\.spaces-widget-card[\s\S]*transition:\s*none !important/);
});

test('OS polish keyboard agent images: chat images are focusable buttons activatable with Enter/Space like click', () => {
  assert.match(AGENT_STORE, /img\.setAttribute\('role', 'button'\);/);
  assert.match(AGENT_STORE, /img\.tabIndex = 0;/);
  assert.match(AGENT_STORE, /img\.setAttribute\('aria-label', 'Open attached image in a new tab'\);/);
  assert.match(AGENT_STORE, /img\.alt = 'Attached image';/);
  assert.match(AGENT_STORE, /img\.addEventListener\('click', \(\) => window\.open\(src, '_blank'\)\);/);
  assert.match(AGENT_STORE, /img\.addEventListener\('keydown',[\s\S]*?if \(e\.key !== 'Enter' && e\.key !== ' ' && e\.key !== 'Spacebar'\) return;\s*e\.preventDefault\(\);\s*window\.open\(src, '_blank'\);/);
  assert.match(MODULE_CSS.agent, /\.chat-image\s*\{[^}]*transition:\s*box-shadow 140ms ease/);
  assert.match(MODULE_CSS.agent, /\.chat-image:focus-visible\s*\{[^}]*outline:\s*none;\s*box-shadow:\s*var\(--os-focus-ring\)/);
  const agentReduced = mediaBlock(MODULE_CSS.agent, '@media (prefers-reduced-motion: reduce)');
  assert.match(agentReduced, /\.chat-image\s*\{[^}]*transition:\s*none !important/);
});

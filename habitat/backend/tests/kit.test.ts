// Fidelity Pass Step 1 — the kit resolution test.
//
// The divergence report's root cause #1: module CSS across the rebuild
// referenced a token family (--panel, --ink, --line, --sky) and shared
// classes (.card, .panel-card) that were defined NOWHERE, so whole surfaces
// rendered with transparent backgrounds and missing borders while every
// contract suite stayed green. This test makes that failure loud: every
// var(--…) referenced by a shipped module (CSS, fragments, store sources)
// or by the window itself must resolve to a definition in the window kit
// (window/style.css) or the module's own stylesheet, and the shared kit
// classes must exist in the window sheet.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const HABITAT = path.resolve(__dirname, '..', '..', '..');
const WINDOW_CSS = path.join(HABITAT, 'window', 'style.css');

function* walk(dir: string): Generator<string> {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'dist-test') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else yield full;
  }
}

function definedTokens(css: string): Set<string> {
  const out = new Set<string>();
  for (const m of css.matchAll(/(--[a-z0-9-]+)\s*:/gi)) out.add(m[1]);
  return out;
}

function referencedTokens(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(/var\(\s*(--[a-z0-9-]+)\s*\)/gi)) out.add(m[1]);
  return out;
}

const windowCss = fs.readFileSync(WINDOW_CSS, 'utf8');
const windowTokens = definedTokens(windowCss);

test('kit: the shared classes exist in the window sheet', () => {
  for (const cls of ['card', 'panel-card', 'panel-line', 'muted', 'dashboard-section-title']) {
    assert.match(windowCss, new RegExp(`\\.${cls}[\\s,{]`, 'm'), `.${cls} must be defined in window/style.css`);
  }
});

test('kit: every token the window itself references is defined', () => {
  for (const ref of referencedTokens(windowCss)) {
    assert.ok(windowTokens.has(ref), `window/style.css references undefined token ${ref}`);
  }
});

test('kit: every shipped module token reference resolves', () => {
  const modulesRoot = path.join(HABITAT, 'modules');
  const failures: string[] = [];
  for (const moduleDir of walk(modulesRoot)) void moduleDir;
  // Group files by module (modules/<author>/<name>/…)
  const byModule = new Map<string, string[]>();
  for (const file of walk(modulesRoot)) {
    const rel = path.relative(modulesRoot, file);
    const parts = rel.split(path.sep);
    if (parts.length < 3) continue;
    const key = parts.slice(0, 2).join('/');
    byModule.set(key, [...(byModule.get(key) ?? []), file]);
  }
  for (const [mod, files] of byModule) {
    const own = new Set<string>(windowTokens);
    for (const f of files) {
      if (f.endsWith('.css')) for (const t of definedTokens(fs.readFileSync(f, 'utf8'))) own.add(t);
    }
    for (const f of files) {
      if (!/\.(css|html|ts)$/.test(f)) continue;
      for (const ref of referencedTokens(fs.readFileSync(f, 'utf8'))) {
        if (!own.has(ref)) failures.push(`${mod}: ${path.relative(modulesRoot, f)} references undefined token ${ref}`);
      }
    }
  }
  assert.deepEqual(failures, [], failures.join('\n'));
});

test('kit: the seeded starter widgets reference only defined tokens', () => {
  const seeds = fs.readFileSync(path.join(HABITAT, 'backend', 'src', 'spaces.ts'), 'utf8');
  for (const ref of referencedTokens(seeds)) {
    assert.ok(windowTokens.has(ref), `backend/src/spaces.ts seed references undefined token ${ref}`);
  }
});

test('kit: navigate is called with one route argument everywhere (Fidelity Step 10)', () => {
  // host.navigate(route) sets location.hash = route; the two-argument
  // form navigate(author, name) silently drops the second argument
  // and lands on a dead hash. Module compilation is transpile-only,
  // so the type error never surfaced — ten call sites carried it.
  // The documented form is navigate('#/m/<author>/<name>').
  const modulesRoot = path.join(HABITAT, 'modules');
  const failures: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(p); continue; }
      if (!entry.name.endsWith('.ts')) continue;
      const text = fs.readFileSync(p, 'utf8');
      if (/\.navigate\(\s*['"][^'"]*['"]\s*,/.test(text)) failures.push(path.relative(modulesRoot, p));
    }
  };
  walk(modulesRoot);
  assert.deepEqual(failures, [], `two-argument navigate calls remain in: ${failures.join(', ')}`);
});

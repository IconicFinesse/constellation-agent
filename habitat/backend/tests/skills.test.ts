// Phase 4 Step 4 — skills core: front-matter discovery over
// skills/<name>/SKILL.md, malformed skills surfaced (never catalogued,
// never fatal), and the catalog's ride through the transient context.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { SkillsStore, parseSkillFrontMatter } from '../src/skills';
import { runTurn, type TurnDeps } from '../src/engine';
import { CONFIG_DEFAULTS } from '../src/config';
import { TrailStore } from '../src/trail';
import type { CallResult } from '../src/provider';

function tmpL2(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-skills-'));
}

function writeSkill(l2: string, id: string, content: string): void {
  fs.mkdirSync(path.join(l2, 'skills', id), { recursive: true });
  fs.writeFileSync(path.join(l2, 'skills', id, 'SKILL.md'), content);
}

const GOOD = ['---', 'name: Module Check', 'description: How to verify a freshly written module.', '---', '', '# Module Check', '', 'Body text.'].join('\n');

test('skills: front matter parses; the catalog carries valid skills only', () => {
  const l2 = tmpL2();
  writeSkill(l2, 'module-check', GOOD);
  writeSkill(l2, 'no-description', ['---', 'name: Nameless', '---', '', '# x'].join('\n'));
  writeSkill(l2, 'no-frontmatter', '# Just a heading\n');
  fs.writeFileSync(path.join(l2, 'skills', 'stray.txt'), 'not a skill');
  const store = new SkillsStore(l2);
  const list = store.list();
  assert.equal(list.length, 3);
  const good = list.find((s) => s.id === 'module-check');
  assert.equal(good?.name, 'Module Check');
  assert.equal(good?.description, 'How to verify a freshly written module.');
  assert.equal(good?.error, undefined);
  assert.ok(list.find((s) => s.id === 'no-description')?.error?.includes('no description'));
  assert.ok(list.find((s) => s.id === 'no-frontmatter')?.error);
  const catalog = store.catalog();
  assert.equal(catalog.length, 1);
  assert.equal(catalog[0].id, 'module-check');
  const read = store.read('module-check');
  assert.ok(read?.body.includes('Body text.'));
  assert.equal(store.read('../module-check'), null);
});

test('skills: parseSkillFrontMatter tolerates CRLF and missing blocks', () => {
  assert.deepEqual(parseSkillFrontMatter('no front matter'), {});
  const fm = parseSkillFrontMatter('---\r\nname: X\r\ndescription: Y\r\n---\r\nbody');
  assert.equal(fm.name, 'X');
  assert.equal(fm.description, 'Y');
});

test('skills: the catalog rides the transient context; bodies never do', async () => {
  const l2 = tmpL2();
  writeSkill(l2, 'module-check', GOOD);
  const store = new SkillsStore(l2);
  const seen: { role: string; content: string }[][] = [];
  const facts = { ttftMs: 10, generationMs: 5, promptTokens: 50, cachedTokens: 0, completionTokens: 7, providerHost: 'test', httpStatus: 200 };
  const chatFn = (async (opts: { messages: { role: string; content: string }[] }) => {
    seen.push(opts.messages);
    return { content: 'a reply', facts, toolCalls: [] } as CallResult;
  }) as never;
  const deps: TurnDeps = { cfg: { ...CONFIG_DEFAULTS }, l1Dir: l2, l2Dir: l2, chatFn, skillCatalog: () => store.catalog() };
  await runTurn(deps, { userText: 'hi', emit: () => {} });
  const joined = seen[0].map((m) => m.content).join('\n');
  assert.ok(joined.includes('[skills catalog]'));
  assert.ok(joined.includes('How to verify a freshly written module.'));
  assert.ok(!joined.includes('Body text.'), 'the skill body is never injected');
  const notes = new TrailStore(l2, 500).readAll().flatMap((r) => r.steps).filter((s) => s.kind === 'hook' && s.module === 'core/skills');
  assert.equal(notes.length, 1);
  assert.ok(notes[0].note?.includes('module-check'));
});

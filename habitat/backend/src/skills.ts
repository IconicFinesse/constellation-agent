// Skills core (Phase 4, D-4-4/D-4-5): know-how as files in the
// writable private layer — L1 `skills/<name>/SKILL.md`, v1's format family
// (front matter: name + description). Discovery reads front matter
// only; a skill's BODY enters a turn only when the agent deliberately
// reads the file (an ordinary, trail-visible dispatch). The catalog
// that rides the transient context is names + one-line descriptions.
//
// A malformed skill is an index entry with an error, never a crash
// and never a silent absence — the admin can see what failed to load.

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { parseYaml } from './yaml';

export const SKILL_NAME_RE = /^[a-z0-9][a-z0-9-_]*$/;

export interface SkillEntry {
  /** The directory name — the skill's identity. */
  id: string;
  name: string;
  description: string;
  /** Where the skill sits in a turn (Fidelity Step 8): 2.0 has exactly
   *  one placement — the catalog rides the transient context and the
   *  body is read on demand. Stated on the entry so the contract is
   *  visible in the data, the way v1's front matter stated it. */
  placement: 'transient';
  /** Set when the skill could not be read as a skill; it is listed
   *  (so the failure is visible) but never catalogued to the agent. */
  error?: string;
}

export function parseSkillFrontMatter(content: string): { name?: string; description?: string } {
  const match = String(content || '').match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return {};
  const parsed = parseYaml(match[1]) as Record<string, unknown>;
  return {
    name: typeof parsed.name === 'string' ? parsed.name : undefined,
    description: typeof parsed.description === 'string' ? parsed.description : undefined,
  };
}

export class SkillsStore {
  readonly dir: string;

  constructor(dataDir: string) {
    this.dir = path.join(dataDir, 'skills');
  }

  list(): SkillEntry[] {
    if (!existsSync(this.dir)) return [];
    const entries: SkillEntry[] = [];
    for (const id of readdirSync(this.dir).sort()) {
      if (!SKILL_NAME_RE.test(id)) continue;
      const file = path.join(this.dir, id, 'SKILL.md');
      if (!existsSync(file) || !statSync(path.join(this.dir, id)).isDirectory()) continue;
      try {
        const fm = parseSkillFrontMatter(readFileSync(file, 'utf8'));
        if (!fm.description) {
          entries.push({ id, name: fm.name ?? id, description: '', placement: 'transient', error: 'front matter has no description — the catalog cannot describe this skill' });
        } else {
          entries.push({ id, name: fm.name ?? id, description: fm.description, placement: 'transient' });
        }
      } catch (err) {
        entries.push({ id, name: id, description: '', placement: 'transient', error: err instanceof Error ? err.message : 'unreadable' });
      }
    }
    return entries;
  }

  /** The catalog the agent sees: valid skills only, name + description. */
  catalog(): { id: string; name: string; description: string }[] {
    return this.list()
      .filter((s) => !s.error)
      .map((s) => ({ id: s.id, name: s.name, description: s.description }));
  }

  read(id: string): { entry: SkillEntry; body: string } | null {
    if (!SKILL_NAME_RE.test(id)) return null;
    const file = path.join(this.dir, id, 'SKILL.md');
    if (!existsSync(file)) return null;
    const entry = this.list().find((s) => s.id === id);
    if (!entry) return null;
    return { entry, body: readFileSync(file, 'utf8') };
  }
}

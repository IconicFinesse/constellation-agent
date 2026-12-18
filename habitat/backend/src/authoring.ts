// The agent-authoring kit seeder (Phase 2B Step 4). The kit — the
// development skill family, the module template, and the reference
// module's source — ships in the image and is seeded into the writable
// layer at <l1>/authoring/, where the agent's own file tools can read it.
// Seeding is wholesale on a kit-version change and a no-op otherwise; the
// kit directory is reference material, not a workspace (the skill text
// says so), so refresh-on-version is the honest rule.
import * as fs from 'fs';
import * as path from 'path';

export const KIT_VERSION = '10';

function kitSourceDir(): string | null {
  const candidates: (string | undefined)[] = [process.env.CA_AUTHORING_DIR, '/opt/ca/authoring'];
  let dir = __dirname;
  for (let i = 0; i < 6; i++) { candidates.push(path.join(dir, 'authoring')); dir = path.dirname(dir); }
  for (const c of candidates) {
    if (c && fs.existsSync(path.join(c, 'development', 'SKILL.md'))) return c;
  }
  return null;
}

function referenceSourceDir(imageModulesRoot: string): string | null {
  const candidates = [path.join(imageModulesRoot, '_core', 'reference')];
  let dir = __dirname;
  for (let i = 0; i < 6; i++) { candidates.push(path.join(dir, 'modules', '_core', 'reference')); dir = path.dirname(dir); }
  for (const c of candidates) if (fs.existsSync(path.join(c, 'module.yaml'))) return c;
  return null;
}

function copyDir(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else if (entry.isFile()) fs.copyFileSync(s, d);
  }
}

/** Seed (or refresh) <l1>/authoring/. Returns what it did. */
export function seedAuthoring(dataDir: string, imageModulesRoot: string): 'seeded' | 'current' | 'unavailable' {
  const dest = path.join(dataDir, 'authoring');
  const stamp = path.join(dest, '.kit-version');
  try {
    if (fs.readFileSync(stamp, 'utf8').trim() === KIT_VERSION) return 'current';
  } catch { /* not seeded yet */ }
  const kit = kitSourceDir();
  if (!kit) return 'unavailable';
  fs.rmSync(dest, { recursive: true, force: true });
  copyDir(kit, dest);
  const ref = referenceSourceDir(imageModulesRoot);
  if (ref) copyDir(ref, path.join(dest, 'reference-module'));
  seedSkills(dataDir, kit);
  fs.writeFileSync(stamp, KIT_VERSION + '\n');
  return 'seeded';
}

/** Seed the shipped skill library (Fidelity Step 8): the kit carries
 *  `skills-seed/<id>/SKILL.md` packs ported from v1's library where
 *  they honestly port. Seeding is ADDITIVE — a skill already in the
 *  layer (Brauk's or the agent's own work) is never overwritten; the
 *  kit refreshes its reference copies, not the live catalog. */
export function seedSkills(dataDir: string, kitDir: string): string[] {
  const src = path.join(kitDir, 'skills-seed');
  const seeded: string[] = [];
  if (!fs.existsSync(src)) return seeded;
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const skillFile = path.join(src, entry.name, 'SKILL.md');
    if (!fs.existsSync(skillFile)) continue;
    const destDir = path.join(dataDir, 'skills', entry.name);
    if (fs.existsSync(path.join(destDir, 'SKILL.md'))) continue;
    fs.mkdirSync(destDir, { recursive: true });
    fs.copyFileSync(skillFile, path.join(destDir, 'SKILL.md'));
    seeded.push(entry.name);
  }
  return seeded;
}

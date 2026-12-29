// The editable authoring kit lives with product source at
// <l1>/system/authoring. Nothing recopies it over a version change;
// product git history is its update and reset path. Only the private
// skill catalog seeds additively from the kit's skills-seed folder.
import * as fs from 'fs';
import * as path from 'path';

/** The active authoring kit directory, or the explicit factory fallback. */
export function kitRoot(dataDir: string, factoryRoot = '/opt/ca/factory'): string | null {
  for (const c of [path.join(dataDir, 'system', 'authoring'), path.join(factoryRoot, 'authoring')]) {
    if (fs.existsSync(path.join(c, 'development', 'SKILL.md'))) return c;
  }
  return null;
}

/** Seed missing shipped skills into L2; existing private skills are
 *  never overwritten. Returns the ids added this boot. */
export function seedSkills(dataDir: string, kitDir: string | null): string[] {
  if (!kitDir) return [];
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

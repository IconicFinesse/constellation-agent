import fs from 'node:fs';
import path from 'node:path';

// The admin's profile (Phase 3 Step 7): display name + about, stored as
// one small JSON record in L2. Deliberately minimal — Phase 4's memory
// and identity work builds on this record rather than beside it.

export interface Profile { displayName: string; about: string }

const EMPTY: Profile = { displayName: '', about: '' };

function profileFile(l2Dir: string): string {
  return path.join(l2Dir, 'profile.json');
}

export function readProfile(l2Dir: string): Profile {
  try {
    const parsed = JSON.parse(fs.readFileSync(profileFile(l2Dir), 'utf8')) as Partial<Profile>;
    return { displayName: String(parsed.displayName ?? ''), about: String(parsed.about ?? '') };
  } catch {
    return { ...EMPTY };
  }
}

export function writeProfile(l2Dir: string, profile: Profile): Profile {
  const clean: Profile = {
    displayName: String(profile.displayName ?? '').slice(0, 120),
    about: String(profile.about ?? '').slice(0, 2000),
  };
  const file = profileFile(l2Dir);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(clean, null, 2));
  fs.renameSync(tmp, file);
  return clean;
}

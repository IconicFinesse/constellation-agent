import fs from 'node:fs';
import path from 'node:path';

// The admin's profile (Phase 3 Step 7): display name + about, stored as
// one small JSON record in L1. Account/display metadata only — 0.106.0's
// model-facing identity is the separate, curated identity/soul.md and
// identity/user.md pair, and never synchronizes from this record.
// Fidelity Step 4 added `welcomeHidden`: v1 kept the dashboard welcome
// preference server-side (~/config/dashboard.yaml, dashboard-prefs.js
// the single owner) so it follows the user across browsers; this record
// is 2.0's owner of the same fact. Writes MERGE over the existing
// record — a caller updating one field never clobbers the others.

export interface Profile { displayName: string; handle: string; about: string; welcomeHidden: boolean }

const EMPTY: Profile = { displayName: '', handle: '', about: '', welcomeHidden: false };

function profileFile(dataDir: string): string {
  return path.join(dataDir, 'profile.json');
}

export function readProfile(dataDir: string): Profile {
  try {
    const parsed = JSON.parse(fs.readFileSync(profileFile(dataDir), 'utf8')) as Partial<Profile>;
    return {
      displayName: String(parsed.displayName ?? ''),
      handle: String(parsed.handle ?? ''),
      about: String(parsed.about ?? ''),
      welcomeHidden: parsed.welcomeHidden === true,
    };
  } catch {
    return { ...EMPTY };
  }
}

export function writeProfile(dataDir: string, patch: Partial<Profile>): Profile {
  const current = readProfile(dataDir);
  const clean: Profile = {
    displayName: String(patch.displayName ?? current.displayName).slice(0, 120),
    // The @handle (Fidelity Step 8, v1's identity card): one token,
    // no @ — the card adds it.
    handle: String(patch.handle ?? current.handle).replace(/^@+/, '').replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 60),
    about: String(patch.about ?? current.about).slice(0, 2000),
    welcomeHidden: typeof patch.welcomeHidden === 'boolean' ? patch.welcomeHidden : current.welcomeHidden,
  };
  const file = profileFile(dataDir);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(clean, null, 2));
  fs.renameSync(tmp, file);
  return clean;
}

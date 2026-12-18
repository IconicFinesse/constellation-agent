import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readProfile, writeProfile } from '../src/profile';

// Fidelity Step 4: the profile record owns the welcome-hidden
// preference (config-backed, as v1 kept it server-side). Writes merge
// over the existing record — a caller updating one field must never
// clobber the others (the settings page posts name/about; the welcome
// toggle posts welcomeHidden alone).

function tmpL2(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-profile-'));
}

test('profile: defaults, merge semantics, welcomeHidden round-trip', () => {
  const l2 = tmpL2();
  assert.deepEqual(readProfile(l2), { displayName: '', handle: '', about: '', welcomeHidden: false });

  writeProfile(l2, { displayName: 'Brauk', about: 'Montana' });
  assert.deepEqual(readProfile(l2), { displayName: 'Brauk', handle: '', about: 'Montana', welcomeHidden: false });

  // The welcome toggle posts its field alone — name/about survive.
  writeProfile(l2, { welcomeHidden: true });
  assert.deepEqual(readProfile(l2), { displayName: 'Brauk', handle: '', about: 'Montana', welcomeHidden: true });

  // And a settings save does not resurrect the panel.
  writeProfile(l2, { displayName: 'Brauk W', about: '' });
  assert.deepEqual(readProfile(l2), { displayName: 'Brauk W', handle: '', about: '', welcomeHidden: true });

  writeProfile(l2, { welcomeHidden: false });
  assert.equal(readProfile(l2).welcomeHidden, false);
});

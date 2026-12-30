import * as fs from 'fs';
import * as path from 'path';
import { noteChange } from './versioning';

/** Identity files are deliberately curated and always resident in context.
 *  The cap bounds that residency without turning identity into a memory store. */
export const IDENTITY_MAX_CHARS = 16_000;

export type IdentityKind = 'soul' | 'user';

export interface IdentityDocument {
  kind: IdentityKind;
  name: string;
  content: string;
  chars: number;
  truncated: boolean;
  error?: string;
}

const FILES: Record<IdentityKind, string> = { soul: 'soul.md', user: 'user.md' };

export class IdentityStore {
  readonly dataDir: string;
  readonly dir: string;

  constructor(dataDir: string) {
    this.dataDir = dataDir;
    this.dir = path.join(dataDir, 'identity');
  }

  read(kind: IdentityKind, projection: 'stored' | 'prompt' = 'stored'): IdentityDocument {
    if (!(kind in FILES)) throw new Error(`unknown identity kind: ${String(kind)}`);
    const name = FILES[kind];
    const file = path.join(this.dir, name);
    if (!fs.existsSync(file)) {
      return { kind, name, content: '', chars: 0, truncated: false };
    }
    let content: string;
    try {
      content = fs.readFileSync(file, 'utf8');
    } catch (err) {
      return {
        kind, name, content: '', chars: 0, truncated: false,
        error: err instanceof Error ? err.message : 'identity file unreadable',
      };
    }
    if (projection === 'prompt' && content.length > IDENTITY_MAX_CHARS) {
      return {
        kind, name,
        content: content.slice(0, IDENTITY_MAX_CHARS) + `\n[identity truncated at ${IDENTITY_MAX_CHARS.toLocaleString('en-US')} characters]`,
        chars: content.length, truncated: true,
      };
    }
    return { kind, name, content, chars: content.length, truncated: false };
  }

  all(projection: 'stored' | 'prompt' = 'stored'): { soul: IdentityDocument; user: IdentityDocument } {
    return { soul: this.read('soul', projection), user: this.read('user', projection) };
  }

  write(kind: IdentityKind, content: string): IdentityDocument {
    if (!(kind in FILES)) throw new Error(`unknown identity kind: ${String(kind)}`);
    if (typeof content !== 'string') throw new Error('identity content must be text');
    if (content.length > IDENTITY_MAX_CHARS) {
      throw new Error(`identity document is too long (maximum ${IDENTITY_MAX_CHARS.toLocaleString('en-US')} characters)`);
    }
    fs.mkdirSync(this.dir, { recursive: true });
    const file = path.join(this.dir, FILES[kind]);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, content, 'utf8');
    fs.renameSync(tmp, file);
    noteChange(this.dataDir, `identity/${FILES[kind]}`, `identity ${FILES[kind]} updated`);
    return this.read(kind);
  }
}

/** Copy product starter identity documents only when the private file is
 *  absent. Existing files — including intentionally empty ones — win. */
export function seedIdentity(dataDir: string): IdentityKind[] {
  const srcDir = path.join(dataDir, 'system', 'starter', 'identity');
  const store = new IdentityStore(dataDir);
  const added: IdentityKind[] = [];
  for (const kind of ['soul', 'user'] as const) {
    const src = path.join(srcDir, FILES[kind]);
    const dest = path.join(store.dir, FILES[kind]);
    if (!fs.existsSync(src) || fs.existsSync(dest)) continue;
    store.write(kind, fs.readFileSync(src, 'utf8'));
    added.push(kind);
  }
  return added;
}

// Host-side product installer/updater. The runtime image carries no
// product copy in L0; Brauk/Iris/Nell prepare a release bundle from a
// GitHub checkout and mount it read-only at /release for this one-shot
// command. It provisions an empty L1 or applies an offered release to
// an existing L1 with the same validation rules as the server.
import * as fs from 'fs';
import * as path from 'path';
import { SystemLayer, type SystemStatus } from './system-layer';
import { ModuleHost } from './modules';

export interface ImportOptions {
  dataDir: string;
  releaseRoot: string;
  validator?: (candidateRoot: string) => Promise<void>;
}

function candidateValidator(dataDir: string): (candidateRoot: string) => Promise<void> {
  return async (candidateRoot: string): Promise<void> => {
    const validatorPrivate = path.join(dataDir, '.system-state', 'validator-private');
    fs.mkdirSync(validatorPrivate, { recursive: true });
    const candidate = new ModuleHost({
      productRoot: path.join(candidateRoot, 'modules'),
      writableRoot: validatorPrivate,
      dataDir,
      cacheDir: path.join(dataDir, '.module-cache'),
    });
    await candidate.validateAll();
  };
}

export async function importProduct(opts: ImportOptions): Promise<SystemStatus> {
  const validator = opts.validator ?? candidateValidator(opts.dataDir);
  const make = (): SystemLayer => new SystemLayer({ dataDir: opts.dataDir, releaseRoot: opts.releaseRoot, validator });
  const layer = make();
  if (!fs.existsSync(path.join(opts.releaseRoot, 'product-release.json')) || !fs.existsSync(path.join(opts.releaseRoot, 'product.bundle'))) {
    throw new Error(`no host release bundle mounted at ${opts.releaseRoot}`);
  }
  if (!layer.hasRepo()) {
    const boot = await layer.bootstrap();
    if (boot.state !== 'current') throw new Error(boot.message ?? 'product bootstrap failed');
    return boot;
  }
  let status = await layer.prepareBoot();
  if (status.state === 'pending' || status.state === 'deferred' || status.state === 'requested') {
    await layer.requestUpdate();
    status = await make().prepareBoot();
  }
  if (status.state === 'current') return status;
  throw new Error(status.message ?? `product import stopped in state ${status.state}`);
}

if (require.main === module) {
  const dataDir = process.env.DATA_DIR || '/l1';
  const releaseRoot = process.env.CA_RELEASE_DIR || '/release';
  importProduct({ dataDir, releaseRoot })
    .then((status) => {
      console.log(`product import: ${status.state}${status.action ? ` (${status.action})` : ''} — version=${status.version} live=${status.liveCommit ?? 'none'} seeded=${status.seededCommit ?? 'none'} local_commits=${status.localCommits}`);
    })
    .catch((err) => {
      console.error(`product import failed: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    });
}

// The durable trail store. Lives in L1 under engine-log/ — durable volume
// storage from day one (v1's trail was swept by a tmp janitor; that failure
// mode is designed out here, not patched around). Content-free records only,
// strictly validated on write AND on read.
import * as fs from 'fs';
import * as path from 'path';
import { TrailRecord, validateTrailRecord } from './types';

export class TrailStore {
  private file: string;
  private ringSize: number;

  constructor(dataDir: string, ringSize: number) {
    const dir = path.join(dataDir, 'engine-log');
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, 'turns.jsonl');
    this.ringSize = ringSize;
  }

  append(rec: TrailRecord): void {
    const err = validateTrailRecord(rec);
    if (err) throw new Error(`trail record rejected: ${err}`);
    fs.appendFileSync(this.file, JSON.stringify(rec) + '\n');
    if (rec.state === 'finished') this.prune();
  }

  /** Keep the newest ringSize finished records (with their started pairs)
   *  plus any orphan started records. Rewrite is atomic (tmp + rename)
   *  within the same durable directory. */
  private prune(): void {
    const all = this.readAll();
    const finished = all.filter((r) => r.state === 'finished');
    if (finished.length <= this.ringSize) return;
    const keepFinished = new Set(finished.slice(-this.ringSize).map((r) => r.turnId));
    const kept = all.filter((r) => r.state === 'started' ? true : keepFinished.has(r.turnId))
      .filter((r, idx, arr) => r.state !== 'started' || keepFinished.has(r.turnId) || !arr.some((x) => x.state === 'finished' && x.turnId === r.turnId));
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, kept.map((r) => JSON.stringify(r)).join('\n') + '\n');
    fs.renameSync(tmp, this.file);
  }

  readAll(): TrailRecord[] {
    let raw = '';
    try { raw = fs.readFileSync(this.file, 'utf8'); } catch { return []; }
    const out: TrailRecord[] = [];
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try {
        const rec = JSON.parse(line) as TrailRecord;
        if (!validateTrailRecord(rec)) out.push(rec);
      } catch { /* a corrupt line is skipped, never fatal — same rule as stream frames */ }
    }
    return out;
  }

  recent(limit: number): TrailRecord[] {
    return this.readAll().slice(-limit);
  }
}

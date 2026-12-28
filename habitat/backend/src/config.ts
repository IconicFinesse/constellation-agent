// L1 config loading. L1 is the admin zone: Brauk's config, readable by the
// backend service, never writable by agent code and never visible to the sandbox.
import * as fs from 'fs';
import * as path from 'path';

export interface CaConfig {
  port: number;
  /** Provider endpoint — the FULL chat-completions URL (the transport POSTs verbatim; v1 lesson). */
  providerUrl: string;
  providerHost: string;
  model: string;
  /** Vision (0.83.0): the configured model accepts images. An explicit
   *  flag — the engine never probes the provider's catalog; it follows
   *  the model Brauk picks. Off = the pipeline is text-only, exactly
   *  as before. */
  vision: boolean;
  /** Trail retention: the v1 product default (P1-D4, settled 2026-12-15). */
  trailRingSize: number;
  /** Compaction (0.86.0, D-C-1): the configured model's true context
   *  window in tokens. The engine manages the prompt's approach to it
   *  (compaction.ts); 0 disables compaction. Seeded with the default
   *  model's verified window on Synthetic (512k, checked against the
   *  provider's models page 2026-12-20) — changing the model means
   *  checking this number, exactly like the model field itself. The
   *  engine never guesses it and never probes a catalog for it. */
  contextWindow: number;
  /** Sandbox runner sidecar URL (Step 5). The backend never holds the Docker socket; the runner does. */
  runnerUrl: string;
  /** Parallel safe-tool dispatch (0.87.0): the most parallel-marked
   *  tool calls the engine runs at once inside one model batch. Default
   *  4 (Hermes runs 8, but its tool set is lighter); clamped 1–16. */
  toolParallelMax: number;
}

export const CONFIG_DEFAULTS: CaConfig = {
  port: 3220,
  providerUrl: 'https://api.synthetic.new/v1/chat/completions',
  providerHost: 'api.synthetic.new',
  model: 'hf:deepseek-ai/DeepSeek-V4.1-Flash-1214',
  vision: false,
  trailRingSize: 500,
  contextWindow: 512000,
  runnerUrl: 'http://runner:3300',
  toolParallelMax: 4,
};

/** Load config from <dataDir>/config.json, falling back to defaults per field.
 *  Unknown keys are ignored; wrong-typed values fall back rather than crash. */
export function loadConfig(dataDir: string): CaConfig {
  const cfg: CaConfig = { ...CONFIG_DEFAULTS };
  const envPort = Number(process.env.PORT);
  if (Number.isFinite(envPort) && envPort > 0) cfg.port = envPort;
  if (process.env.RUNNER_URL) cfg.runnerUrl = process.env.RUNNER_URL;
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8')) as Record<string, unknown>;
  } catch {
    return cfg; // no config file yet — defaults are the product's starting state
  }
  if (typeof raw.providerUrl === 'string' && raw.providerUrl.length > 0) {
    cfg.providerUrl = raw.providerUrl;
    try { cfg.providerHost = new URL(raw.providerUrl).host; } catch { /* keep default host label */ }
  }
  if (typeof raw.model === 'string' && raw.model.length > 0) cfg.model = raw.model;
  if (typeof raw.vision === 'boolean') cfg.vision = raw.vision;
  if (typeof raw.trailRingSize === 'number' && raw.trailRingSize > 0) cfg.trailRingSize = Math.floor(raw.trailRingSize);
  if (typeof raw.contextWindow === 'number' && raw.contextWindow >= 0) cfg.contextWindow = Math.floor(raw.contextWindow);
  if (typeof raw.toolParallelMax === 'number' && raw.toolParallelMax > 0) cfg.toolParallelMax = Math.min(16, Math.max(1, Math.floor(raw.toolParallelMax)));
  return cfg;
}

/** Provider overrides live in the service corner (Fidelity Step 8):
 *  the Settings UI edits endpoint + model, and the service may only
 *  write its own corner of L1 — Brauk's config.json stays the base,
 *  these values layer over it. */
function providerOverridePath(dataDir: string): string {
  return path.join(dataDir, '.service', 'provider-config.json');
}

export function readProviderOverride(dataDir: string): { providerUrl?: string; model?: string; vision?: boolean; contextWindow?: number } {
  try {
    const raw = JSON.parse(fs.readFileSync(providerOverridePath(dataDir), 'utf8')) as Record<string, unknown>;
    const out: { providerUrl?: string; model?: string; vision?: boolean; contextWindow?: number } = {};
    if (typeof raw.providerUrl === 'string' && raw.providerUrl.length > 0) out.providerUrl = raw.providerUrl;
    if (typeof raw.model === 'string' && raw.model.length > 0) out.model = raw.model;
    if (typeof raw.vision === 'boolean') out.vision = raw.vision;
    if (typeof raw.contextWindow === 'number' && raw.contextWindow >= 0) out.contextWindow = Math.floor(raw.contextWindow);
    return out;
  } catch {
    return {};
  }
}

export function saveProviderOverride(dataDir: string, patch: { providerUrl?: string; model?: string; vision?: boolean; contextWindow?: number }): void {
  const current = readProviderOverride(dataDir);
  const next = { ...current, ...patch };
  const file = providerOverridePath(dataDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(next, null, 2), { mode: 0o600 });
}

/** Apply the service-corner provider override over a loaded config. */
export function applyProviderOverride(cfg: CaConfig, dataDir: string): CaConfig {
  const o = readProviderOverride(dataDir);
  if (o.providerUrl) {
    cfg.providerUrl = o.providerUrl;
    try { cfg.providerHost = new URL(o.providerUrl).host; } catch { /* keep the loaded host label */ }
  }
  if (o.model) cfg.model = o.model;
  if (o.vision !== undefined) cfg.vision = o.vision;
  if (o.contextWindow !== undefined) cfg.contextWindow = o.contextWindow;
  return cfg;
}

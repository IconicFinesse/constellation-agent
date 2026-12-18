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
  /** Trail retention: the v1 product default (P1-D4, settled 2026-12-15). */
  trailRingSize: number;
  /** History compaction threshold, in tokens — a named config value, never a magic number in code (F5). */
  compactionThresholdTokens: number;
  /** Sandbox runner sidecar URL (Step 5). The backend never holds the Docker socket; the runner does. */
  runnerUrl: string;
}

export const CONFIG_DEFAULTS: CaConfig = {
  port: 3220,
  providerUrl: 'https://api.synthetic.new/v1/chat/completions',
  providerHost: 'api.synthetic.new',
  model: 'hf:deepseek-ai/DeepSeek-V4.1-Flash-1214',
  trailRingSize: 500,
  compactionThresholdTokens: 200000,
  runnerUrl: 'http://runner:3300',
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
  if (typeof raw.trailRingSize === 'number' && raw.trailRingSize > 0) cfg.trailRingSize = Math.floor(raw.trailRingSize);
  if (typeof raw.compactionThresholdTokens === 'number' && raw.compactionThresholdTokens > 0) {
    cfg.compactionThresholdTokens = Math.floor(raw.compactionThresholdTokens);
  }
  return cfg;
}

/** Provider overrides live in the service corner (Fidelity Step 8):
 *  the Settings UI edits endpoint + model, and the service may only
 *  write its own corner of L1 — Brauk's config.json stays the base,
 *  these values layer over it. */
function providerOverridePath(dataDir: string): string {
  return path.join(dataDir, '.service', 'provider-config.json');
}

export function readProviderOverride(dataDir: string): { providerUrl?: string; model?: string } {
  try {
    const raw = JSON.parse(fs.readFileSync(providerOverridePath(dataDir), 'utf8')) as Record<string, unknown>;
    const out: { providerUrl?: string; model?: string } = {};
    if (typeof raw.providerUrl === 'string' && raw.providerUrl.length > 0) out.providerUrl = raw.providerUrl;
    if (typeof raw.model === 'string' && raw.model.length > 0) out.model = raw.model;
    return out;
  } catch {
    return {};
  }
}

export function saveProviderOverride(dataDir: string, patch: { providerUrl?: string; model?: string }): void {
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
  return cfg;
}

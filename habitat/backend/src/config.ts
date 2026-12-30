// L1 config loading. L1 is the admin zone: Brauk's config, readable by the
// backend service, never writable by agent code and never visible to the sandbox.
import * as fs from 'fs';
import * as path from 'path';
import type { ReplayReasoning } from './prefix';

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
  /** Dedicated vision routing (0.107.0): the private Model Manager's four
   *  config.json keys. Read fresh for each new turn by the server so a
   *  Model Manager save applies without a restart. */
  visionEnabled: boolean;
  visionProviderUrl: string;
  visionModel: string;
  visionContextWindow: number;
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
  /** Provider transport hardening (0.88.0): the silent-hang guard. 0
   *  (default, 0.105.0) derives an adaptive budget per call in provider.ts
   *  (STALL_BASE_MS 180 s, 240 s over 50k prompt tokens, 300 s over 100k,
   *  STALL_REASONING_FLOOR_MS 600 s for reasoning models — Hermes's
   *  stale-stream patience); a positive value is the operator's explicit
   *  fixed deadline and wins. */
  providerStallMs: number;
  /** Total attempts per model call (first try included); clamped 1–10. */
  providerMaxAttempts: number;
  /** Backoff between attempts: min(retryMaxMs, base × 2^(n−1)) × jitter. */
  providerRetryBaseMs: number;
  providerRetryMaxMs: number;
  /** `max_tokens` sent with every model call; 0 leaves the field off. */
  maxOutputTokens: number;
  /** `temperature` on the request body; null omits the field entirely. */
  temperature: number | null;
  /** Global tool-result cap (0.89.0): a tool result longer than this is
   *  stored as a 20k preview + pointer, with the full text spilled to
   *  L1/workspaces/spill/. 0 disables the cap. */
  maxToolResultChars: number;
  /** Compaction trigger (0.90.0): compact when the estimated prompt
   *  crosses this share of contextWindow (D-C-2: default 0.85). */
  compactionThresholdRatio: number;
  /** God-thread preparation (0.102.0): prepare a candidate when the
   *  estimate crosses this share of contextWindow (default 0.70).
   *  Config-only tuning in v1. */
  compactionPrepareRatio: number;
  /** Dedicated compactor route (0.102.0). null = the main model on a
   *  separate call; string = explicit extractor model, config-only. */
  compactionModel: string | null;
  /** Reasoning replay (0.94.0): whether stored assistant thinking traces
   *  are echoed back to the provider on later calls. 'auto' (default)
   *  echoes them only on tool_calls turns; 'always' on every stored
   *  trace; 'never' sends none. */
  replayReasoning: ReplayReasoning;
  /** Context hygiene (0.95.0): the memory injection cap in chars. Over
   *  budget, memory files are truncated at the file boundary with a
   *  visible "(memory truncated at N chars)" note. 0 disables the cap. */
  memoryInjectMaxChars: number;
  /** Context hygiene (0.95.0): only images from the last N history
   *  messages are re-sent to the provider; older images degrade to a
   *  "[image omitted — older than N messages]" note. */
  visionMaxAgeMessages: number;
}

export const CONFIG_DEFAULTS: CaConfig = {
  port: 3220,
  providerUrl: 'https://api.synthetic.new/v1/chat/completions',
  providerHost: 'api.synthetic.new',
  model: 'hf:deepseek-ai/DeepSeek-V4.1-Flash-1214',
  vision: false,
  visionEnabled: false,
  visionProviderUrl: '',
  visionModel: '',
  visionContextWindow: 0,
  trailRingSize: 500,
  contextWindow: 512000,
  runnerUrl: 'http://runner:3300',
  toolParallelMax: 4,
  providerStallMs: 0,
  providerMaxAttempts: 3,
  providerRetryBaseMs: 1_000,
  providerRetryMaxMs: 15_000,
  maxOutputTokens: 32_768,
  temperature: null,
  maxToolResultChars: 60_000,
  compactionThresholdRatio: 0.85,
  compactionPrepareRatio: 0.70,
  compactionModel: null,
  replayReasoning: 'auto',
  memoryInjectMaxChars: 12_000,
  visionMaxAgeMessages: 12,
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
  if (typeof raw.visionEnabled === 'boolean') cfg.visionEnabled = raw.visionEnabled;
  if (typeof raw.visionProviderUrl === 'string') cfg.visionProviderUrl = raw.visionProviderUrl.trim();
  if (typeof raw.visionModel === 'string') cfg.visionModel = raw.visionModel.trim();
  if (typeof raw.visionContextWindow === 'number' && Number.isFinite(raw.visionContextWindow)) {
    cfg.visionContextWindow = Math.min(10_000_000, Math.max(0, Math.floor(raw.visionContextWindow)));
  }
  if (typeof raw.trailRingSize === 'number' && raw.trailRingSize > 0) cfg.trailRingSize = Math.floor(raw.trailRingSize);
  if (typeof raw.contextWindow === 'number' && raw.contextWindow >= 0) cfg.contextWindow = Math.floor(raw.contextWindow);
  if (typeof raw.toolParallelMax === 'number' && raw.toolParallelMax > 0) cfg.toolParallelMax = Math.min(16, Math.max(1, Math.floor(raw.toolParallelMax)));
  if (typeof raw.providerStallMs === 'number' && raw.providerStallMs > 0) cfg.providerStallMs = Math.floor(raw.providerStallMs);
  if (typeof raw.providerMaxAttempts === 'number' && raw.providerMaxAttempts > 0) cfg.providerMaxAttempts = Math.min(10, Math.max(1, Math.floor(raw.providerMaxAttempts)));
  if (typeof raw.providerRetryBaseMs === 'number' && raw.providerRetryBaseMs >= 0) cfg.providerRetryBaseMs = Math.floor(raw.providerRetryBaseMs);
  if (typeof raw.providerRetryMaxMs === 'number' && raw.providerRetryMaxMs >= 0) cfg.providerRetryMaxMs = Math.floor(raw.providerRetryMaxMs);
  if (typeof raw.maxOutputTokens === 'number' && raw.maxOutputTokens >= 0) cfg.maxOutputTokens = Math.floor(raw.maxOutputTokens);
  if (typeof raw.temperature === 'number' && Number.isFinite(raw.temperature)) cfg.temperature = Math.min(2, Math.max(-2, raw.temperature));
  if (typeof raw.maxToolResultChars === 'number' && raw.maxToolResultChars >= 0) cfg.maxToolResultChars = Math.floor(raw.maxToolResultChars);
  if (typeof raw.compactionThresholdRatio === 'number' && raw.compactionThresholdRatio > 0 && raw.compactionThresholdRatio < 1) cfg.compactionThresholdRatio = Math.min(0.99, Math.max(0.05, raw.compactionThresholdRatio));
  if (typeof raw.compactionPrepareRatio === 'number' && raw.compactionPrepareRatio > 0 && raw.compactionPrepareRatio < 1) cfg.compactionPrepareRatio = Math.min(0.99, Math.max(0.05, raw.compactionPrepareRatio));
  if (typeof raw.compactionModel === 'string' && raw.compactionModel.trim()) cfg.compactionModel = raw.compactionModel.trim();
  if (raw.replayReasoning === 'auto' || raw.replayReasoning === 'always' || raw.replayReasoning === 'never') cfg.replayReasoning = raw.replayReasoning;
  if (typeof raw.memoryInjectMaxChars === 'number' && raw.memoryInjectMaxChars >= 0) cfg.memoryInjectMaxChars = Math.floor(raw.memoryInjectMaxChars);
  if (typeof raw.visionMaxAgeMessages === 'number' && raw.visionMaxAgeMessages >= 0) cfg.visionMaxAgeMessages = Math.floor(raw.visionMaxAgeMessages);
  return cfg;
}

export interface DedicatedVisionConfig {
  visionEnabled: boolean;
  visionProviderUrl: string;
  visionModel: string;
  visionContextWindow: number;
}

/** Fresh next-turn read of ONLY the four dedicated-vision keys from
 *  config.json (0.107.0). The rest of config stays boot-loaded as today;
 *  Model Manager's merge-only writer lands here without a restart. Missing,
 *  malformed or wrong-typed values degrade to disabled defaults, never throw. */
export function readDedicatedVisionConfig(dataDir: string): DedicatedVisionConfig {
  const out: DedicatedVisionConfig = {
    visionEnabled: CONFIG_DEFAULTS.visionEnabled,
    visionProviderUrl: CONFIG_DEFAULTS.visionProviderUrl,
    visionModel: CONFIG_DEFAULTS.visionModel,
    visionContextWindow: CONFIG_DEFAULTS.visionContextWindow,
  };
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8')) as Record<string, unknown>;
    if (typeof raw.visionEnabled === 'boolean') out.visionEnabled = raw.visionEnabled;
    if (typeof raw.visionProviderUrl === 'string') out.visionProviderUrl = raw.visionProviderUrl.trim();
    if (typeof raw.visionModel === 'string') out.visionModel = raw.visionModel.trim();
    if (typeof raw.visionContextWindow === 'number' && Number.isFinite(raw.visionContextWindow)) {
      out.visionContextWindow = Math.min(10_000_000, Math.max(0, Math.floor(raw.visionContextWindow)));
    }
  } catch { /* absent or invalid config: disabled defaults */ }
  return out;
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

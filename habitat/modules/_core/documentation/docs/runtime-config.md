# Runtime and Config

## Shape

Two containers: the **backend** (the agent's home: API, engine,
module host) and the **runner** (the sandbox sidecar — the only
holder of the Docker socket). The backend binds port **3220** to the
LAN and tailnet addresses only; the runner publishes no ports.

## Config keys (`config.json`, private L2 root)

`config.json` is the admin's file at the private layer root (`/l1/config.json`,
addressed as `L2/config.json`). `loadConfig` reads it at boot; unknown keys
are ignored and wrong-typed values fall back to defaults.

| Key | Default | Meaning |
| --- | --- | --- |
| `port` | 3220 (env `PORT` wins) | The backend's listen port |
| `providerUrl` | `https://api.synthetic.new/v1/chat/completions` | The full endpoint the transport posts to |
| `model` | `hf:deepseek-ai/DeepSeek-V4.1-Flash-1214` | The model every turn requests |
| `vision` | `false` | The main model accepts images; Settings-overridable |
| `visionEnabled` | `false` | Enable dedicated vision routing when main vision is off |
| `visionProviderUrl` | `""` | Dedicated chat-completions URL; blank reuses main |
| `visionModel` | `""` | Dedicated model id for image-bearing calls |
| `visionContextWindow` | `0` | Dedicated token window; 0 → conservative 128,000 default |
| `contextWindow` | 512000 | Configured main model window in tokens |
| `runnerUrl` | `http://runner:3300` | The sandbox sidecar (env `RUNNER_URL` wins) |
| `trailRingSize` | 500 | Trail records kept in the ring |
| `toolParallelMax` | 4 (clamped 1–16) | Max parallel-marked safe tools per model batch |
| `providerStallMs` | 0 | 0 = adaptive stall budget; positive = fixed deadline |
| `providerMaxAttempts` | 3 (clamped 1–10) | Attempts per model call including the first |
| `providerRetryBaseMs` | 1000 | Retry backoff base |
| `providerRetryMaxMs` | 15000 | Retry backoff cap |
| `maxOutputTokens` | 32768 | Request `max_tokens`; 0 leaves it off |
| `temperature` | `null` | Request temperature; null omits the field |
| `maxToolResultChars` | 60000 | Global tool-result cap; 0 disables (spill under `L2/workspaces/spill/`) |
| `compactionThresholdRatio` | 0.85 | Compact when the estimate crosses this share of the window |
| `compactionPrepareRatio` | 0.70 | Prepare a candidate above this share |
| `compactionModel` | `null` | Extract with the main model (separate call) or a named model |
| `replayReasoning` | `"auto"` | Echo stored reasoning traces: `auto`/`always`/`never` |
| `memoryInjectMaxChars` | 12000 | Memory injection cap in chars; 0 disables |
| `visionMaxAgeMessages` | 12 | How many recent messages may re-send images |

Settings edits to `providerUrl`, `model`, `vision`, and `contextWindow`
land in the service corner as overrides and win over this file — see
[Provider and Models](docs/provider-and-models.md). The four `vision*`
keys are read fresh from this file each turn so Model Manager saves
apply without a restart; see [Dedicated Vision Routing](docs/vision-routing.md).
Engine tuning keys are described with the behavior they change in
[The Engine and the Trail](docs/engine-and-trail.md).

## The service corner

`<l1>/.service/` (private L2, never product source and never exported) is
the only part of the private root the service writes:

- `auth.json` — the password hash and the token secret (0600).
- `provider.json` — the provider API key (0600, write-only via API).
- `provider-config.json` — the Settings provider override
  (`providerUrl`, `model`, `vision`, `contextWindow`; 0600).

## Sandboxes

Code execution runs in one-shot containers under the **gVisor**
runtime (`runsc`), network off, a minimal environment, and declared
outputs collected back into `workspaces/<taskId>/`. Web fetches
(`web_read`) run in the runner on their own egress network, public
addresses only, every redirect hop re-validated.

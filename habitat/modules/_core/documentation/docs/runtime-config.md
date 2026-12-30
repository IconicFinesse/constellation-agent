# Runtime and Config

## Shape

Two containers: the **backend** (the agent's home: API, engine,
module host) and the **runner** (the sandbox sidecar — the only
holder of the Docker socket). The backend binds port **3220** to the
LAN and tailnet addresses only; the runner publishes no ports.

## Config keys (`config.json`, L1)

| Key | Default | Meaning |
| --- | --- | --- |
| `providerUrl` | Synthetic chat-completions URL | The full endpoint the transport posts to |
| `model` | `hf:deepseek-ai/DeepSeek-V4.1-Flash-1214` | The model every turn requests |
| `port` | 3220 (env `PORT` wins) | The backend's listen port |
| `runnerUrl` | `http://runner:3300` | The sandbox sidecar |
| `trailRingSize` | 500 | Trail records kept in the ring |
| `visionEnabled` | `false` | Enable dedicated vision routing when main vision is off |
| `visionProviderUrl` | `""` | Dedicated chat-completions URL; blank reuses main |
| `visionModel` | `""` | Dedicated model id for image-bearing calls |
| `visionContextWindow` | `0` | Dedicated token window; 0 → conservative 128,000 default |

Settings edits to `providerUrl` and `model` land in the service
corner as overrides and win over this file — see [Provider and
Models](docs/provider-and-models.md). The four `vision*` keys are read
fresh from this file each turn so Model Manager saves apply without a
restart; see [Dedicated Vision Routing](docs/vision-routing.md).

## The service corner

`<l1>/.service/` is the only part of L1 the service writes:

- `auth.json` — the password hash and the token secret (0600).
- `provider-key` — the provider API key (0600, write-only via API).
- `provider.json` — the Settings provider override.

## Sandboxes

Code execution runs in one-shot containers under the **gVisor**
runtime (`runsc`), network off, a minimal environment, and declared
outputs collected back into `workspaces/<taskId>/`. Web fetches
(`web_read`) run in the runner on their own egress network, public
addresses only, every redirect hop re-validated.

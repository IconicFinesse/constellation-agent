# Constellation Agent 2.0

Constellation Agent is a self-hosted AI agent rebuilt around modules all the
way down. CA 2.0 runs as a Debian container: a TypeScript backend engine, a thin
web window that projects backend state, and product modules that are editable
source. The current source image reports **0.106.0** in `habitat/Dockerfile`.

**CA v1 is preserved, not deleted.** The complete v1 application, its native
packaging, tests, documentation, and history live under
[`legacy/v1/`](legacy/v1/). The v1-to-v2 capability record is
[`legacy/v1/PARITY.md`](legacy/v1/PARITY.md): some capabilities are ported,
some are partial, and others remain absent while their future is decided.

<p align="center">
  <img src=".github/brand/readme-hero.webp" alt="Constellation Agent standing on a planet ledge beneath a star field" width="640" />
</p>

## Architecture

- **L0 — program image.** Read-only CA program at `/opt/ca`: backend engine,
  window build, module compiler/host, and `VERSION`. It carries no product
  modules or private state.
- **L1 — editable product source.** A sparse git checkout at `/l1/system`
  containing shipped `_core` modules, the authoring kit, starter assets, and
  the product rail. Changes go through validated changesets and can be reset
  to the accepted release without an image rebuild.
- **L2 — private lived-in state.** The `/l1` volume root holds config,
  `.service/`, private modules, spaces, memory, skills, identity, sessions, the
  trail, workspaces, and uploads. L2 has its own git history and never goes to GitHub.

The backend owns turns, tool dispatch, the consent gate, sessions, and the
durable trail. It holds no Docker socket. A runner sidecar is the only
component with Docker socket access; `run_code` executes in disposable,
network-off sandbox containers and screenshot captures use a disposable
browser container. The window is served by the backend and holds no truth of
its own.

Start with the product documentation index at
[`habitat/modules/_core/documentation/docs/index.json`](habitat/modules/_core/documentation/docs/index.json)
or the [overview](habitat/modules/_core/documentation/docs/overview.md).

## Quick start

Requirements: Docker Engine with Compose, plus Node.js >= 20 for host-side
product-release commands.

```bash
git clone https://github.com/IconicFinesse/constellation-agent.git
cd constellation-agent

# Compose requires both deployment doors to be set.
export CA2_BIND_LAN=<lan-bind-address>
export CA2_BIND_TAILNET=<tailnet-bind-address>

# Build the runtime image and the build-only sandbox/browser images.
docker compose -f habitat/compose.yaml --profile build-only build

# Prepare and import the product bundle into a fresh L1 volume, then start.
bash habitat/drills/prepare-product-release.sh
docker compose -f habitat/compose.yaml up -d
bash habitat/provision.sh
bash habitat/drills/import-product.sh --release habitat/.product-release
docker compose -f habitat/compose.yaml restart ca2
```

The backend listens on port `3220` on the two configured bind addresses. The
running service writes `config.json` under L1; the provider endpoint, model,
and write-only API key are configured through **Settings**. Provider keys and
auth material stay in the L2 `.service/` corner and are never exposed to the
sandbox or agent-visible environment. See
[runtime and config](habitat/modules/_core/documentation/docs/runtime-config.md)
and
[provider and models](habitat/modules/_core/documentation/docs/provider-and-models.md).

## Development and verification

All commands below run from the repository root:

```bash
# Backend: TypeScript build, full backend suite, and runner web tests.
cd habitat/backend
npm ci
npm run build
npm test
node --test ../runner/web.test.mjs
cd ../..

# Window: compile the browser bundle.
cd habitat/window
npm ci
npm run build
cd ../..
```

The habitat Docker build also compiles the backend and window and runs the
backend tests inside the build stage. Build one image at a time on a
deployment host. Use `docker compose -f habitat/compose.yaml config` to
validate the stack, and the lifecycle scripts under `habitat/drills/` to prove
updates, backup/restore, and recovery against canary files.

## Editing the product

L1 (`/l1/system`) is the editable product checkout. Use `system_edit` for a
multi-file changeset or a routed single-file `file_write`/`file_delete` aimed
at L1; the candidate is compiled, loaded, committed once, and activated only
if validation passes. Use `system_reset` or **Admin → System** to restore a
module to the accepted release, inspect release diffs, or export a product
bundle for a normal PR handoff. Export bundles contain product history only —
never private L2 data.

The host-side release flow is documented in
[the system layer](habitat/modules/_core/documentation/docs/system-layer.md).
Detailed architecture, module contracts, layers, safety, API reference, and
DOX rules live under
[`habitat/modules/_core/documentation/docs/`](habitat/modules/_core/documentation/docs/).

## Legacy v1

[`legacy/v1/`](legacy/v1/) is the complete archived CA v1 tree: browser-resident
runtime, thin server, CLI, tests, native Electron packaging, VS Code launch
configuration, and the original planning/provenance documents. It remains
runnable from that directory with its own `npm ci` and `node space serve`
instructions in [`legacy/v1/README.md`](legacy/v1/README.md).

v1 release tags and releases stay unchanged. The root
[`Release Desktop (v1)`](.github/workflows/release-desktop.yml) workflow is
explicitly v1/v0.66-fork-only and resolves both historical pre-move tags and
the nested layout; CA 2.0 tags are skipped because no CA 2.0 desktop edition
has been defined.

## Provenance and license

Constellation Agent is an independent project built on the
[Space Agent](https://github.com/agent0ai/space-agent) codebase. See
[`FORK.md`](FORK.md) for current provenance and the preserved
[`legacy/v1/FORK.md`](legacy/v1/FORK.md) for the original v1 fork charter.
MIT-licensed; the original copyright notice is retained in [`LICENSE`](LICENSE).

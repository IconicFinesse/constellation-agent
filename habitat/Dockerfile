# Constellation Agent 2.0 — habitat image (Phase 0 skeleton; Phase 1 backend since Step 1)
# L0: the shipped system layer. Replaced whole by an image update; never written at runtime.
# Debian 13, headless, minimal — preconfigured for CA's job, not a general-purpose PC.

# --- build stage: compile and test the TypeScript backend (discarded after build) ---
FROM debian:13-slim AS build
RUN apt-get update \
 && apt-get install -y --no-install-recommends nodejs npm git \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /build
COPY backend/ ./backend/
COPY window/ ./window/
COPY authoring/ ./authoring/
COPY modules/ ./modules/
COPY starter/ ./starter/
COPY root/ ./root/
COPY runner/ ./runner/
COPY drills/ ./drills/
RUN cd backend && npm ci --no-audit --no-fund && npm run build && timeout 900 npm test && node --test ../runner/web.test.mjs
RUN cd window && npm ci --no-audit --no-fund && npm run build
# Validate the product trees that will be bundled by host provisioning.
# This is a build-time check only; no product tree is copied into L0.
RUN node - <<'NODE'
const path = require('path');
const { ModuleHost } = require('/build/backend/dist/modules');
const host = new ModuleHost({
  productRoot: '/build/modules',
  writableRoot: '/tmp/ca-build-validator',
  dataDir: '/tmp/ca-build-validator',
  cacheDir: '/tmp/ca-build-cache',
});
host.validateAll().then(() => console.log('shipped product modules validated')).catch((err) => { console.error(err); process.exit(1); });
NODE

# --- runtime stage ---
FROM debian:13-slim
# Backend runtime: Node (Debian 13's packaged version). The backend uses Node
# stdlib only — the one node_modules exception is the TypeScript compiler,
# which ships deliberately (Phase 2B D-2B-8: modules are TypeScript, compiled
# at load by the module host).
RUN apt-get update \
 && apt-get install -y --no-install-recommends nodejs ca-certificates git \
 && rm -rf /var/lib/apt/lists/*

# Non-root service user. The backend runs as this user, never root.
RUN useradd --create-home --shell /usr/sbin/nologin ca

# One writable layer (Filesystem Layout Fix, 2026-12-17): /l1 is the
# only data volume (config, the .service corner, every working tree,
# and the user's brauk/ home), owned by ca; the volume mounts over it
# at runtime. L0 is the image itself (/opt/ca), read-only.
RUN mkdir -p /l1 /opt/ca \
 && chown ca:ca /l1

COPY --from=build /build/backend/dist /opt/ca/backend/dist
COPY --from=build /build/window/dist /opt/ca/window/dist
COPY --from=build /build/backend/node_modules/typescript /opt/ca/compiler/typescript
COPY --from=build /build/backend/module-types/ca-broker.d.ts /opt/ca/broker.d.ts
COPY --from=build /build/backend/module-types/ca-host.d.ts /opt/ca/host.d.ts
RUN echo "ca2-habitat 0.122.0" > /opt/ca/VERSION \
 && chown -R root:root /opt/ca \
 && chmod -R a+rX /opt/ca

USER ca
WORKDIR /opt/ca
EXPOSE 3220
ENV L1_DIR=/l1 L2_DIR=/l2 PORT=3220
CMD ["node", "/opt/ca/backend/dist/server.js"]

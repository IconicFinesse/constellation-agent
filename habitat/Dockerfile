# Constellation Agent 2.0 — habitat image (Phase 0 skeleton; Phase 1 backend since Step 1)
# L0: the shipped system layer. Replaced whole by an image update; never written at runtime.
# Debian 13, headless, minimal — preconfigured for CA's job, not a general-purpose PC.

# --- build stage: compile the TypeScript backend (discarded after build) ---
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
# Factory seed authored on the host from the exact source commit (see
# drills/prepare-product-seed.sh). The placeholder dir makes a missing
# seed explain itself instead of failing as an opaque Docker COPY error.
COPY .product-seed/ ./product-seed/
RUN test -s product-seed/product-release.json && test -s product-seed/product.bundle \
      && test -d product-seed/modules/_core && test -d product-seed/authoring \
      && test -d product-seed/starter && test -s product-seed/root/AGENTS.md \
      || { echo "factory seed missing — run habitat/drills/prepare-product-seed.sh before docker build" >&2; exit 1; }
RUN node -e "const fs=require('fs'),c=require('crypto');const r=JSON.parse(fs.readFileSync('product-seed/product-release.json','utf8'));const actual=c.createHash('sha256').update(fs.readFileSync('product-seed/product.bundle')).digest('hex');if(actual!==r.bundleSha256)throw new Error('factory bundle sha256 mismatch');if(!/^[0-9a-f]{40}$/.test(r.commit))throw new Error('factory commit invalid');const out=require('child_process').execFileSync('git',['bundle','list-heads','product-seed/product.bundle'],{encoding:'utf8'});if(!out.split(/\s+/).includes(r.commit))throw new Error('factory bundle lacks product commit');console.log('factory seed verified',r.version,r.commit.slice(0,8),r.bundleSha256)" \
RUN node - <<'NODE'
const fs = require('fs'), path = require('path'), crypto = require('crypto');
function digest(root, rel = '') {
  const rows = [];
  for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const p = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) rows.push(...digest(root, p));
    else if (e.isFile()) rows.push(p + ' ' + crypto.createHash('sha256').update(fs.readFileSync(path.join(root, p))).digest('hex'));
  }
  return rows;
}
for (const tree of ['modules/_core', 'authoring', 'starter', 'root']) {
  const a = digest(tree).join('\n'), b = digest('product-seed/' + tree).join('\n');
  if (a !== b) throw new Error('factory tree ' + tree + ' differs from source files');
}
console.log('factory seed trees match source files (empty directories ignored)');
NODE
RUN cd backend && npm ci --no-audit --no-fund && npm run build && timeout 900 npm test && node --test ../runner/web.test.mjs
RUN cd window && npm ci --no-audit --no-fund && npm run build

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
COPY --from=build /build/product-seed/ /opt/ca/factory/
RUN echo "ca2-habitat 0.103.1" > /opt/ca/VERSION \
 && chown -R root:root /opt/ca \
 && chmod -R a+rX /opt/ca

USER ca
WORKDIR /opt/ca
EXPOSE 3220
ENV L1_DIR=/l1 L2_DIR=/l2 PORT=3220 CA_FACTORY_DIR=/opt/ca/factory
CMD ["node", "/opt/ca/backend/dist/server.js"]

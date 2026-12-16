# Constellation Agent 2.0 — habitat image (Phase 0 skeleton; Phase 1 backend since Step 1)
# L0: the shipped system layer. Replaced whole by an image update; never written at runtime.
# Debian 13, headless, minimal — preconfigured for CA's job, not a general-purpose PC.

# --- build stage: compile the TypeScript backend (discarded after build) ---
FROM debian:13-slim AS build
RUN apt-get update \
 && apt-get install -y --no-install-recommends nodejs npm \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /build
COPY backend/ ./backend/
COPY window/ ./window/
RUN cd backend && npm ci --no-audit --no-fund && npm run build && npm test
RUN cd window && npm ci --no-audit --no-fund && npm run build

# --- runtime stage ---
FROM debian:13-slim
# Backend runtime: Node (Debian 13's packaged version). The backend uses Node
# stdlib only — no node_modules ship in the runtime image.
RUN apt-get update \
 && apt-get install -y --no-install-recommends nodejs ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# Non-root service user. The backend runs as this user, never root.
RUN useradd --create-home --shell /usr/sbin/nologin ca

# Trust zones: /l1 (admin config, root-owned, not writable by ca) and
# /l2 (agent world, owned by ca). The volumes mount over these at runtime.
RUN mkdir -p /l1 /l2 /opt/ca \
 && chown ca:ca /l2 \
 && chmod 755 /l1

COPY --from=build /build/backend/dist /opt/ca/backend/dist
COPY --from=build /build/window/dist /opt/ca/window/dist
RUN echo "ca2-habitat 0.16.0" > /opt/ca/VERSION \
 && chown -R root:root /opt/ca \
 && chmod -R a+rX /opt/ca

USER ca
WORKDIR /opt/ca
EXPOSE 3220
ENV L1_DIR=/l1 L2_DIR=/l2 PORT=3220
CMD ["node", "/opt/ca/backend/dist/server.js"]

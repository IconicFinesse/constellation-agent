# Constellation Agent 2.0 — habitat image skeleton (Phase 0)
# L0: the shipped system layer. Replaced whole by an image update; never written at runtime.
# Debian 13, headless, minimal — preconfigured for CA's job, not a general-purpose PC.
FROM debian:13-slim

# Backend runtime baked in (Phase 0 placeholder uses Node stdlib only, no npm deps).
# Pinned by the base image digest at build time; package versions are Debian 13's.
RUN apt-get update \
 && apt-get install -y --no-install-recommends nodejs ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# Non-root service user. The backend (Phase 1+) runs as this user, never root.
RUN useradd --create-home --shell /usr/sbin/nologin ca

# Trust zones: /l1 (admin config, root-owned, not writable by ca) and
# /l2 (agent world, owned by ca). The volumes mount over these at runtime.
RUN mkdir -p /l1 /l2 /opt/ca \
 && chown ca:ca /l2 \
 && chmod 755 /l1

COPY placeholder/ /opt/ca/placeholder/
RUN echo "ca2-habitat 0.1.1" > /opt/ca/VERSION \
 && chown -R root:root /opt/ca \
 && chmod -R a+rX /opt/ca

USER ca
WORKDIR /opt/ca
EXPOSE 3220
CMD ["node", "/opt/ca/placeholder/server.js"]

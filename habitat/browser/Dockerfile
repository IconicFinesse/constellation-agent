# CA 2.0 browser image — what screenshot captures run in (0.84.0).
# Disposable, non-root, internal-network-only (enforced by the runner
# at create time): the container loads the habitat's own WebUI with a
# five-minute capture token and hands back one viewport PNG.
#
# The Dockerfile and capture.mjs are embedded verbatim in the runner
# for the build-if-missing heal — the twins must stay byte-identical
# (habitat/browser/ is the build-context copy).
FROM debian:13-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      nodejs npm chromium ca-certificates fonts-liberation \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/capture
COPY capture.mjs /opt/capture/capture.mjs
RUN npm init -y >/dev/null \
 && npm install --no-audit --no-fund puppeteer-core@24 \
 && chmod -R a+rX /opt/capture
RUN useradd --create-home --shell /usr/sbin/nologin capture \
 && mkdir -p /work \
 && chown capture:capture /work \
 && echo "ca2-browser 0.1.0" > /BROWSER_VERSION
USER capture
WORKDIR /work

# CA 2.0 sandbox image — what run_code tasks execute in. Disposable, non-root,
# no network (enforced by the runner at create time). Node + Python only.
FROM debian:13-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends nodejs python3 ca-certificates \
 && rm -rf /var/lib/apt/lists/*
RUN useradd --create-home --shell /usr/sbin/nologin sandbox \
 && mkdir -p /work \
 && chown sandbox:sandbox /work \
 && echo "ca2-sandbox 0.1.0" > /SANDBOX_VERSION
USER sandbox
WORKDIR /work

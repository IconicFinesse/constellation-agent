# CA 2.0 sandbox image — what run_code tasks execute in. Disposable, non-root,
# no network (enforced by the runner at create time).
#
# The workshop (0.2.0): this image is the sandbox's tool wall, stocked
# broadly across kinds of work — data and files, media, documents,
# graphics, code, math — not fitted to what CA happens to do today,
# because runtime installs can never persist in a disposable,
# network-off container. It grows by evidence: when a task reaches
# for a tool that is not here, the tool joins the next image build.
# Network tools are deliberately absent (the box has no network).
FROM debian:13-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      nodejs python3 ca-certificates \
      jq sqlite3 unzip zip file git \
      ffmpeg imagemagick \
      pandoc poppler-utils qpdf \
      build-essential \
      python3-numpy python3-scipy python3-pandas python3-pil python3-yaml python3-dateutil \
 && rm -rf /var/lib/apt/lists/*
RUN useradd --create-home --shell /usr/sbin/nologin sandbox \
 && mkdir -p /work \
 && chown sandbox:sandbox /work \
 && echo "ca2-sandbox 0.2.0" > /SANDBOX_VERSION
USER sandbox
WORKDIR /work

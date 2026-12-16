# CA 2.0 sandbox runner — tiny sidecar; the only component with the Docker socket.
FROM debian:13-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends nodejs ca-certificates \
 && rm -rf /var/lib/apt/lists/*
COPY runner.mjs /opt/runner/runner.mjs
EXPOSE 3300
CMD ["node", "/opt/runner/runner.mjs"]

// CA 2.0 sandbox runner — the ONLY component that holds the Docker socket
// (P1-D2, settled 2026-12-15). The backend asks it to do exactly four
// things: run a task in a fresh disposable container, return its declared
// outputs, tear the container down — and (Phase 3 Step 9) fetch a public
// web page for web_read under the egress policy in web.mjs (public
// addresses only, every redirect hop re-validated). Policy is enforced
// HERE, in the runner, not trusted to the caller:
//   - fixed sandbox image, non-root user, all capabilities dropped
//   - network: none. No keys, no L1, no host mounts — files move by
//     explicit archive hand-off (in before the run, declared outputs after)
//   - every container is removed when its run ends, whatever happened
//   - output collection rides a liveness protocol: the workload runs
//     under a wrapper (handed off with the inputs) that records the
//     exit code in /work/.ca2-exit and then waits, and the runner
//     reads the sentinel and the declared outputs back via
//     `docker exec` — under gVisor the archive door is blind both
//     ways at runtime (Phase 5 Step 4 findings: cp from an exited
//     runsc container finds nothing because the filesystem dies
//     with the process, and cp from a RUNNING one finds nothing
//     either because runtime writes live in the sentry's overlay,
//     not the host-side view). Exec enters the sentry, so it sees
//     the real files. Inputs still ride the archive PUT before
//     start, which the gofer serves correctly.
import * as http from 'http';
import { webRead } from './web.mjs';

const SOCK = '/var/run/docker.sock';
const IMAGE = 'ca2-sandbox:0.1.0';
const PORT = 3300;
const MAX_TIMEOUT_MS = 300_000;
// Sandbox runtime (Phase 5 Step 3, D-5-1): gVisor (runsc) for the
// disposable workload containers. The fallback the scope promised
// is one env var away: set SANDBOX_RUNTIME=runc on this service and
// recreate it — the policy around the runtime is unchanged.
const SANDBOX_RUNTIME = process.env.SANDBOX_RUNTIME || 'runsc';

// The sandbox image's Dockerfile, embedded for the build-if-missing
// heal (D-5-3, Phase 5 Step 7). It MUST stay identical to
// habitat/sandbox/Dockerfile — that file is the build-context copy;
// this one exists so the runner can rebuild the image from nothing
// but the Docker socket after an external prune takes it (the
// Phase 3 Step 9 incident: the image vanished silently and
// run_code 500'd until a human rebuilt it).
const SANDBOX_DOCKERFILE = `# CA 2.0 sandbox image — what run_code tasks execute in. Disposable, non-root,
# no network (enforced by the runner at create time). Node + Python only.
FROM debian:13-slim
RUN apt-get update \\
 && apt-get install -y --no-install-recommends nodejs python3 ca-certificates \\
 && rm -rf /var/lib/apt/lists/*
RUN useradd --create-home --shell /usr/sbin/nologin sandbox \\
 && mkdir -p /work \\
 && chown sandbox:sandbox /work \\
 && echo "ca2-sandbox 0.1.0" > /SANDBOX_VERSION
USER sandbox
WORKDIR /work
`;

let healInFlight = null;

/** Build the sandbox image if it is missing (D-5-3). Serialized:
 *  concurrent callers share one build. Throws on build failure —
 *  a failed heal is loud at the run that needed it, never silent. */
async function ensureSandboxImage() {
  const res = await docker('GET', `/images/${encodeURIComponent(IMAGE)}/json`).catch(() => null);
  if (res && res.status === 200) return;
  if (!healInFlight) {
    healInFlight = (async () => {
      console.log(`sandbox image ${IMAGE} missing — rebuilding (D-5-3 heal)`);
      const built = await docker('POST', `/build?t=${encodeURIComponent(IMAGE)}&dockerfile=Dockerfile`, buildTar({ Dockerfile: SANDBOX_DOCKERFILE }), true);
      const text = built.buf.toString('utf8');
      if (built.status !== 200 || text.includes('"error"')) {
        throw new Error(`sandbox image rebuild failed (${built.status}): ${text.slice(-300)}`);
      }
      console.log(`sandbox image ${IMAGE} rebuilt`);
    })().finally(() => { healInFlight = null; });
  }
  await healInFlight;
}

function docker(method, path, body, raw = false) {
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath: SOCK, method, path }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        if (raw) return resolve({ status: res.statusCode, buf });
        const text = buf.toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* some endpoints return plain text */ }
        resolve({ status: res.statusCode, json, text });
      });
    });
    req.on('error', reject);
    if (body !== undefined && body !== null) {
      if (Buffer.isBuffer(body)) { req.setHeader('Content-Type', 'application/x-tar'); req.write(body); }
      else { req.setHeader('Content-Type', 'application/json'); req.write(JSON.stringify(body)); }
    }
    req.end();
  });
}

// --- minimal ustar writer/reader (files are small text payloads) ---
function tarFile(name, content) {
  const data = Buffer.from(content, 'utf8');
  const header = Buffer.alloc(512, 0);
  header.write(name.slice(0, 100), 0, 'utf8');
  header.write('0000644\0', 100);
  header.write('0000000\0', 108);
  header.write('0000000\0', 116);
  header.write(data.length.toString(8).padStart(11, '0') + '\0', 124);
  header.write(Math.floor(Date.now() / 1000).toString(8).padStart(11, '0') + '\0', 136);
  header.write('        ', 148);
  header.write('0', 156);
  header.write('ustar\0', 257);
  header.write('00', 263);
  let sum = 0;
  for (const b of header) sum += b;
  header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  const pad = (512 - (data.length % 512)) % 512;
  return Buffer.concat([header, data, Buffer.alloc(pad)]);
}

function buildTar(files) {
  const parts = Object.entries(files).map(([name, content]) => tarFile(name, content));
  parts.push(Buffer.alloc(1024, 0));
  return Buffer.concat(parts);
}

function demuxLogs(buf) {
  let stdout = '', stderr = '';
  let off = 0;
  while (off + 8 <= buf.length) {
    const stream = buf[off];
    const size = buf.readUInt32BE(off + 4);
    if (size === 0 || off + 8 + size > buf.length) break;
    const text = buf.subarray(off + 8, off + 8 + size).toString('utf8');
    if (stream === 2) stderr += text; else stdout += text;
    off += 8 + size;
  }
  return { stdout, stderr };
}

/** A hand-off name must stay inside /work: relative, no `..` segment, no
 *  leading slash, no backslashes. A bad name is the CALLER's error (400),
 *  not a server fault (500) — the tar hand-off used to surface Docker's
 *  rejection as a 500 (CA capability report, 2026-12-16). */
function validHandOffName(name) {
  if (typeof name !== 'string' || name.length === 0) return false;
  if (name.startsWith('/') || name.includes('\\')) return false;
  return !name.split('/').some((seg) => seg === '..' || seg === '');
}

function capText(s, max) {
  return s.length > max ? s.slice(0, max) + '\n[truncated]' : s;
}

// The in-sandbox wrapper (see the header's liveness note). It runs
// the workload, writes its exit code to the sentinel, then waits to
// be stopped. Node runs it for both languages — the sandbox image
// always carries node.
const WRAP_JS = `'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const interp = process.argv[2];
const main = process.argv[3];
const child = spawn(interp, ['/work/' + main], { stdio: 'inherit' });
child.on('error', (err) => {
  try { fs.writeFileSync('/work/.ca2-exit', '127'); } catch {}
  console.error('wrapper: spawn failed: ' + err.message);
  setInterval(() => {}, 1000);
});
child.on('exit', (code, signal) => {
  try { fs.writeFileSync('/work/.ca2-exit', String(code === null || code === undefined ? 137 : code)); } catch {}
  setInterval(() => {}, 1000);
});
`;

/** Run a command inside the (running) sandbox container and collect
 *  its stdout. This is the runner's only runtime read channel under
 *  gVisor — see the header's liveness note. Returns null when the
 *  exec itself fails; a non-zero exit yields { exitCode, stdout }. */
async function execIn(id, cmd) {
  const created = await docker('POST', `/containers/${id}/exec`, {
    Cmd: cmd, AttachStdout: true, AttachStderr: true, User: 'sandbox',
  }).catch(() => null);
  if (!created || created.status !== 201 || !created.json?.Id) return null;
  const execId = created.json.Id;
  const started = await docker('POST', `/exec/${execId}/start`, { Detach: false, Tty: false }, true).catch(() => null);
  if (!started) return null;
  const { stdout } = demuxLogs(started.buf);
  const insp = await docker('GET', `/exec/${execId}/json`).catch(() => null);
  return { exitCode: insp?.json?.ExitCode ?? -1, stdout };
}

async function readSentinel(id) {
  const res = await execIn(id, ['cat', '/work/.ca2-exit']).catch(() => null);
  if (!res || res.exitCode !== 0) return null;
  const n = Number(res.stdout.trim());
  return Number.isFinite(n) ? n : null;
}

async function readOutput(id, name) {
  const res = await execIn(id, ['cat', '/work/' + name]).catch(() => null);
  if (!res || res.exitCode !== 0) return null;
  return res.stdout;
}

async function runTask({ taskId, language, code, files, outputs, timeoutMs }) {
  // The container name is the task id; a caller that omits it gets a
  // generated one — two runs must never collide on a shared name
  // (a leftover "undefined" container once blocked every later run).
  taskId = typeof taskId === 'string' && taskId ? taskId : `task-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
  await ensureSandboxImage();
  const mainName = language === 'python' ? 'main.py' : 'main.js';
  const interpreter = language === 'python' ? 'python3' : 'node';
  const create = await docker('POST', '/containers/create?name=' + encodeURIComponent(taskId), {
    Image: IMAGE,
    User: 'sandbox',
    WorkingDir: '/work',
    Cmd: ['node', '/work/.ca2-wrap.js', interpreter, mainName],
    HostConfig: { NetworkMode: 'none', CapDrop: ['ALL'], AutoRemove: false, Runtime: SANDBOX_RUNTIME },
  });
  if (create.status !== 201) throw new Error(`container create failed (${create.status}): ${create.text}`);
  const id = create.json.Id;
  let exitCode = -1;
  let timedOut = false;
  try {
    const tar = buildTar({ ...(files ?? {}), [mainName]: code, '.ca2-wrap.js': WRAP_JS });
    const put = await docker('PUT', `/containers/${id}/archive?path=/work`, tar, true);
    if (put.status !== 200) throw new Error(`input hand-off failed (${put.status})`);
    const start = await docker('POST', `/containers/${id}/start`);
    if (start.status !== 204 && start.status !== 304) throw new Error(`start failed (${start.status})`);
    const cap = Math.min(typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : 120_000, MAX_TIMEOUT_MS);
    // Poll for the wrapper's sentinel. Also watch the container
    // state: if the container itself dies before the sentinel lands
    // (wrapper failure), fall back to its own exit code.
    const deadline = Date.now() + cap;
    let sentinel = null;
    while (Date.now() < deadline) {
      sentinel = await readSentinel(id);
      if (sentinel !== null) break;
      const insp = await docker('GET', `/containers/${id}/json`).catch(() => null);
      if (insp && insp.json && insp.json.State && insp.json.State.Running === false) {
        exitCode = insp.json.State.ExitCode ?? -1;
        break;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    if (sentinel !== null) {
      exitCode = sentinel;
    } else if (exitCode === -1) {
      timedOut = true;
      exitCode = 137;
    }
    let outFiles = {};
    if (!timedOut && Array.isArray(outputs) && outputs.length > 0) {
      for (const name of outputs) {
        const content = await readOutput(id, name);
        if (content !== null) outFiles[name] = content;
      }
    }
    const logs = await docker('GET', `/containers/${id}/logs?stdout=true&stderr=true`, null, true);
    const { stdout, stderr } = demuxLogs(logs.buf);
    return { exitCode, stdout: capText(stdout, 8000), stderr: capText(stderr, 4000), outputs: outFiles, timedOut };
  } finally {
    await docker('DELETE', `/containers/${id}?force=true`).catch(() => {});
  }
}

const server = http.createServer(async (req, res) => {
  const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  if (req.url === '/health') {
    // The sandbox image is this stack's soft spot: it is built once
    // (compose profile build-only) and an external image prune on the
    // host can take it silently — run_code then 500s. Report its
    // presence here so the loss is visible, not discovered.
    let sandboxImage = 'unknown';
    try {
      const res = await docker('GET', `/images/${encodeURIComponent(IMAGE)}/json`);
      sandboxImage = res.status === 200 ? 'present' : 'MISSING';
    } catch { /* health stays up; the flag says unknown */ }
    return json(200, { ok: true, service: 'ca2-sandbox-runner', sandboxImage, sandboxRuntime: SANDBOX_RUNTIME });
  }
  if (req.url === '/web/read' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', async () => {
      try {
        const { url } = JSON.parse(body);
        if (typeof url !== 'string' || !url) return json(400, { ok: false, error: 'url required' });
        const result = await webRead(url);
        return json(200, { ok: true, ...result });
      } catch (err) {
        return json(400, { ok: false, error: err instanceof Error ? err.message : 'web read failed' });
      }
    });
    return;
  }
  if (req.url === '/run' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', async () => {
      try {
        const task = JSON.parse(body);
        if (typeof task.code !== 'string' || !task.code) return json(400, { ok: false, error: 'code required' });
        for (const name of Object.keys(task.files ?? {})) {
          if (!validHandOffName(name)) return json(400, { ok: false, error: `invalid input file name: ${name}` });
        }
        for (const name of task.outputs ?? []) {
          if (!validHandOffName(name)) return json(400, { ok: false, error: `invalid output name: ${name}` });
        }
        const result = await runTask(task);
        return json(200, { ok: true, ...result });
      } catch (err) {
        return json(500, { ok: false, error: err instanceof Error ? err.message : 'run failed' });
      }
    });
    return;
  }
  return json(404, { ok: false, error: 'not found' });
});

/** Reap orphaned sandbox containers at startup. A fresh runner owns
 *  no live runs, so any existing sandbox container is a leftover —
 *  its run's cleanup died with a previous runner (observed in the
 *  Phase 5 Step 7 drills: wrapper-held containers lingered after a
 *  runner redeploy). They hold no network and no data; removing
 *  them is safe and keeps the host's container list honest. */
async function reapOrphanSandboxes() {
  const res = await docker('GET', `/containers/json?all=1&filters=${encodeURIComponent(JSON.stringify({ ancestor: [IMAGE] }))}`).catch(() => null);
  if (!res || res.status !== 200 || !Array.isArray(res.json)) return;
  for (const c of res.json) {
    await docker('DELETE', `/containers/${c.Id}?force=true`).catch(() => {});
    console.log(`reaped orphaned sandbox container ${String(c.Names?.[0] ?? c.Id).replace(/^\//, '')}`);
  }
}

server.listen(PORT, '0.0.0.0', () => {
  console.log(`ca2 sandbox runner listening on ${PORT}`);
  // Heal at startup too, in the background: the common prune case
  // is fixed before the first run_code call ever arrives.
  ensureSandboxImage().catch((err) => console.error('startup sandbox-image heal failed:', err instanceof Error ? err.message : err));
  reapOrphanSandboxes().catch(() => {});
});

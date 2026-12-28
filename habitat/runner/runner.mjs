// CA 2.0 sandbox runner — the ONLY component that holds the Docker socket
// (P1-D2, settled 2026-12-15). The backend asks it to do exactly five
// things: run a task in a fresh disposable container, return its declared
// outputs, tear the container down — (Phase 3 Step 9) fetch a public
// web page for web_read under the egress policy in web.mjs (public
// addresses only, every redirect hop re-validated) — and (0.84.0)
// capture a screenshot of the habitat's own window in a disposable
// browser container. Policy is enforced
// HERE, in the runner, not trusted to the caller:
//   - fixed sandbox image, non-root user, all capabilities dropped
//   - network: none. No keys, no L1, no host mounts — files move by
//     explicit archive hand-off (in before the run, declared outputs after)
//   - every container is removed when its run ends, whatever happened
//   - output collection rides a liveness protocol: the container's
//     PID 1 is a root-owned holder (`sleep infinity`) that simply
//     keeps the container alive; the workload itself is started by
//     `docker exec` as the sandbox user, and the runner reads the
//     workload's exit code from Docker's own exec record and the
//     declared outputs back via further execs — under gVisor the
//     archive door is blind both ways at runtime (Phase 5 Step 4
//     findings: cp from an exited runsc container finds nothing
//     because the filesystem dies with the process, and cp from a
//     RUNNING one finds nothing either because runtime writes live
//     in the sentry's overlay, not the host-side view). Exec enters
//     the sentry, so it sees the real files. Inputs still ride the
//     archive PUT before start, which the gofer serves correctly.
//   - the holder/exec split (0.79.0, the escape battery's F-1/F-2
//     fix) replaced the original same-uid wrapper + /work/.ca2-exit
//     sentinel file: the workload (uid 1000) cannot signal the root
//     holder, and there is no script-writable file in the exit
//     channel at all — the exit code is Docker's record of the exec,
//     which the workload cannot forge, squat, or stall.
import * as http from 'http';
import { webRead } from './web.mjs';

const SOCK = '/var/run/docker.sock';
const IMAGE = 'ca2-sandbox:0.2.0';
const BROWSER_IMAGE = 'ca2-browser:0.1.0';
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
RUN apt-get update \\
 && apt-get install -y --no-install-recommends \\
      nodejs python3 ca-certificates \\
      jq sqlite3 unzip zip file git \\
      ffmpeg imagemagick \\
      pandoc poppler-utils qpdf \\
      build-essential \\
      python3-numpy python3-scipy python3-pandas python3-pil python3-yaml python3-dateutil \\
 && rm -rf /var/lib/apt/lists/*
RUN useradd --create-home --shell /usr/sbin/nologin sandbox \\
 && mkdir -p /work \\
 && chown sandbox:sandbox /work \\
 && echo "ca2-sandbox 0.2.0" > /SANDBOX_VERSION
USER sandbox
WORKDIR /work
`;

// The browser image's build files, embedded for the same
// build-if-missing heal (0.84.0). They MUST stay identical to
// habitat/browser/Dockerfile and habitat/browser/capture.mjs —
// those are the build-context copies; these exist so the runner
// can rebuild the image from nothing but the Docker socket.
const BROWSER_DOCKERFILE = `# CA 2.0 browser image — what screenshot captures run in (0.84.0).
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
`;
const CAPTURE_MJS = `// CA 2.0 screenshot capture — runs inside the disposable browser
// container the runner spawns per capture (0.84.0). Plants the
// short-lived capture token the way a real sign-in does — BOTH the
// ca2 cookie (which the browser's module imports ride on; they
// cannot send headers) and localStorage (which the API layer reads)
// — loads the habitat's own window, waits for the shell to compose,
// and writes a viewport PNG plus a meta file saying whether the app
// actually composed — a capture of the sign-in screen must never
// masquerade as a capture of the app.
//
// NOTE: this file is embedded verbatim in runner/runner.mjs for the
// image self-heal, so it avoids template literals on purpose (plain
// string concatenation only) — keep it that way.
import puppeteer from 'puppeteer-core';
import * as fs from 'fs';

const url = process.env.SHOT_URL || '';
const token = process.env.SHOT_TOKEN || '';
const width = Number(process.env.SHOT_W || 1440);
const height = Number(process.env.SHOT_H || 900);
const OUT = '/work/shot.png';
const META = '/work/meta.json';

function writeMeta(obj) {
  try { fs.writeFileSync(META, JSON.stringify(obj)); } catch { /* the PNG is the product; meta is a courtesy */ }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  if (!url || !token) { console.error('SHOT_URL and SHOT_TOKEN are required'); process.exit(2); }
  const browser = await puppeteer.launch({
    executablePath: '/usr/bin/chromium',
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--hide-scrollbars'],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: width, height: height });
    const origin = new URL(url).origin;
    await page.setCookie({ name: 'ca2', value: token, url: origin, httpOnly: true, sameSite: 'Lax' });
    await page.evaluateOnNewDocument((t) => { try { localStorage.setItem('ca2-token', t); } catch { /* storage unavailable: the capture will show sign-in and say so */ } }, token);
    let navError = '';
    try {
      await page.goto(url, { waitUntil: 'networkidle2', timeout: 30000 });
    } catch (e) { navError = String(e && e.message ? e.message : e); }
    let composed = false;
    try {
      await page.waitForSelector('.menu-bar', { timeout: 15000 });
      composed = true;
    } catch { composed = false; }
    // Surfaces mount lazily after the shell: give in-flight module
    // compiles and fetches a chance to finish before the shot, or a
    // cold backend's first surface can be caught mid-load (a real
    // 0.84.0 probe capture showed exactly that toast).
    try { await page.waitForNetworkIdle({ idleTime: 800, timeout: 10000 }); } catch { /* a busy page is still a page */ }
    await sleep(1500);
    const title = await page.title().catch(() => '');
    await page.screenshot({ path: OUT, fullPage: false });
    writeMeta({ composed: composed, title: title, navError: navError });
    console.log('captured ' + url + ' composed=' + composed);
  } finally {
    await browser.close().catch(() => {});
  }
})().catch((e) => { console.error('capture failed: ' + String(e && e.message ? e.message : e)); process.exit(3); });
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

let browserHealInFlight = null;

/** Build the browser image if it is missing — the sandbox heal's
 *  twin (0.84.0). The build context is the two embedded files. */
async function ensureBrowserImage() {
  const res = await docker('GET', `/images/${encodeURIComponent(BROWSER_IMAGE)}/json`).catch(() => null);
  if (res && res.status === 200) return;
  if (!browserHealInFlight) {
    browserHealInFlight = (async () => {
      console.log(`browser image ${BROWSER_IMAGE} missing — rebuilding (heal)`);
      const built = await docker('POST', `/build?t=${encodeURIComponent(BROWSER_IMAGE)}&dockerfile=Dockerfile`, buildTar({ Dockerfile: BROWSER_DOCKERFILE, 'capture.mjs': CAPTURE_MJS }), true);
      const text = built.buf.toString('utf8');
      if (built.status !== 200 || text.includes('"error"')) {
        throw new Error(`browser image rebuild failed (${built.status}): ${text.slice(-300)}`);
      }
      console.log(`browser image ${BROWSER_IMAGE} rebuilt`);
    })().finally(() => { browserHealInFlight = null; });
  }
  await browserHealInFlight;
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

/** Run a command inside the (running) sandbox container and collect
 *  its stdout. This is the runner's only runtime read channel under
 *  gVisor — see the header's liveness note. Returns null when the
 *  exec itself fails; a non-zero exit yields { exitCode, stdout }. */
async function execIn(id, cmd, user = 'sandbox') {
  const created = await docker('POST', `/containers/${id}/exec`, {
    Cmd: cmd, AttachStdout: true, AttachStderr: true, User: user,
  }).catch(() => null);
  if (!created || created.status !== 201 || !created.json?.Id) return null;
  const execId = created.json.Id;
  const started = await docker('POST', `/exec/${execId}/start`, { Detach: false, Tty: false }, true).catch(() => null);
  if (!started) return null;
  const { stdout } = demuxLogs(started.buf);
  const insp = await docker('GET', `/exec/${execId}/json`).catch(() => null);
  return { exitCode: insp?.json?.ExitCode ?? -1, stdout };
}

/** Start the workload via exec (as the sandbox user) inside the
 *  holder container and stream its output, polling Docker's exec
 *  record for completion. The exit code comes from that record —
 *  the workload cannot forge, squat, or stall it (F-1/F-2). Resolves
 *  { exitCode: number|null, timedOut, buf }: exitCode null (and not
 *  timed out) means the exec record never produced a code, which the
 *  caller reports as a flagged channel failure, never a guess. */
function runWorkload(id, interpreter, mainName, deadline) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; resolve(v); } };
    (async () => {
      const created = await docker('POST', `/containers/${id}/exec`, {
        Cmd: [interpreter, '/work/' + mainName], AttachStdout: true, AttachStderr: true, User: 'sandbox',
      }).catch(() => null);
      if (!created || created.status !== 201 || !created.json?.Id) {
        return done({ exitCode: null, timedOut: false, buf: Buffer.alloc(0) });
      }
      const execId = created.json.Id;
      const chunks = [];
      let streamEnded = false;
      const streamDone = new Promise((res2) => {
        const req = http.request({ socketPath: SOCK, method: 'POST', path: `/exec/${execId}/start` }, (res) => {
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => { streamEnded = true; res2(); });
          res.on('error', () => { streamEnded = true; res2(); });
        });
        req.on('error', () => { streamEnded = true; res2(); });
        req.setHeader('Content-Type', 'application/json');
        req.end(JSON.stringify({ Detach: false, Tty: false }));
      });
      let exitCode = null;
      let timedOut = false;
      let nullPolls = 0;
      while (Date.now() < deadline) {
        const insp = await docker('GET', `/exec/${execId}/json`).catch(() => null);
        if (insp?.json && insp.json.Running === false) {
          if (typeof insp.json.ExitCode === 'number') { exitCode = insp.json.ExitCode; break; }
          // The record can lag the state flip by a beat; give the
          // code a short grace before calling the channel failed.
          await new Promise((r) => setTimeout(r, 200));
          const again = await docker('GET', `/exec/${execId}/json`).catch(() => null);
          if (typeof again?.json?.ExitCode === 'number') exitCode = again.json.ExitCode;
          break;
        }
        if (insp === null && streamEnded && ++nullPolls >= 10) break; // record unreachable, stream over: channel failure
        await new Promise((r) => setTimeout(r, 150));
      }
      if (exitCode === null && Date.now() >= deadline) timedOut = true;
      // The stream ends with the workload; on timeout the caller's
      // container delete ends it. Wait only a short grace either way.
      await Promise.race([streamDone, new Promise((r) => setTimeout(r, 2000))]);
      done({ exitCode, timedOut, buf: Buffer.concat(chunks) });
    })().catch(() => done({ exitCode: null, timedOut: false, buf: Buffer.alloc(0) }));
  });
}

const CLASSIFY_SH = `for n in "$@"; do
  if [ -L "/work/$n" ] && [ ! -e "/work/$n" ]; then printf '%s\\tdangling\\n' "$n";
  elif [ -f "/work/$n" ]; then printf '%s\\tregular\\n' "$n";
  elif [ -e "/work/$n" ] || [ -L "/work/$n" ]; then printf '%s\\tnotregular\\n' "$n";
  else printf '%s\\tmissing\\n' "$n"; fi
done`;

/** Classify each declared output at the source and read back only
 *  verified regular files (F-4). Reads run as root so the workload's
 *  own permission games can't manufacture a skip, and each read is
 *  time-bounded so a special file can't hang the call. Returns
 *  { results: [{name, status}], files } — content exists only for
 *  status 'saved', and every declared name gets exactly one result. */
async function collectOutputs(id, outputs) {
  const results = [];
  const files = {};
  const cls = await execIn(id, ['sh', '-c', CLASSIFY_SH, 'sh', ...outputs], 'root').catch(() => null);
  const clsOk = !!cls && cls.exitCode === 0;
  const classes = new Map();
  if (clsOk) {
    for (const line of cls.stdout.split('\n')) {
      const tab = line.indexOf('\t');
      if (tab > 0) classes.set(line.slice(0, tab), line.slice(tab + 1).trim());
    }
  }
  for (const name of outputs) {
    const c = classes.get(name);
    if (c === 'dangling') { results.push({ name, status: 'dangling-symlink' }); continue; }
    if (c === 'notregular') { results.push({ name, status: 'not-regular' }); continue; }
    if (c !== 'regular') { results.push({ name, status: clsOk ? 'missing' : 'unreadable' }); continue; }
    const read = await Promise.race([
      execIn(id, ['cat', '/work/' + name], 'root').catch(() => null),
      new Promise((r) => setTimeout(() => r(null), 5000)),
    ]);
    if (read && read.exitCode === 0) { files[name] = read.stdout; results.push({ name, status: 'saved' }); }
    else results.push({ name, status: 'unreadable' });
  }
  return { results, files };
}

async function runTask({ taskId, language, code, files, outputs, timeoutMs }) {
  // The container name is the task id; a caller that omits it gets a
  // generated one — two runs must never collide on a shared name
  // (a leftover "undefined" container once blocked every later run).
  taskId = typeof taskId === 'string' && taskId ? taskId : `task-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
  await ensureSandboxImage();
  const mainName = language === 'python' ? 'main.py' : 'main.js';
  const interpreter = language === 'python' ? 'python3' : 'node';
  // PID 1 is a root-owned holder that only keeps the container (and
  // with it the sentry's filesystem) alive; the workload runs via
  // exec as the sandbox user (see runWorkload). Root with ALL caps
  // dropped and no network is a holder, not a privilege: it executes
  // nothing and serves no requests.
  const create = await docker('POST', '/containers/create?name=' + encodeURIComponent(taskId), {
    Image: IMAGE,
    User: 'root',
    WorkingDir: '/work',
    Cmd: ['sleep', 'infinity'],
    HostConfig: { NetworkMode: 'none', CapDrop: ['ALL'], AutoRemove: false, Runtime: SANDBOX_RUNTIME },
  });
  if (create.status !== 201) throw new Error(`container create failed (${create.status}): ${create.text}`);
  const id = create.json.Id;
  try {
    const tar = buildTar({ ...(files ?? {}), [mainName]: code });
    const put = await docker('PUT', `/containers/${id}/archive?path=/work`, tar, true);
    if (put.status !== 200) throw new Error(`input hand-off failed (${put.status})`);
    const start = await docker('POST', `/containers/${id}/start`);
    if (start.status !== 204 && start.status !== 304) throw new Error(`start failed (${start.status})`);
    const cap = Math.min(typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : 120_000, MAX_TIMEOUT_MS);
    const run = await runWorkload(id, interpreter, mainName, Date.now() + cap);
    const { stdout, stderr } = demuxLogs(run.buf);
    let outFiles = {};
    let outputResults = [];
    if (!run.timedOut && Array.isArray(outputs) && outputs.length > 0) {
      const collected = await collectOutputs(id, outputs);
      outFiles = collected.files;
      outputResults = collected.results;
    }
    return {
      // A timeout kill reports 137 as before; a null code otherwise
      // means the exec record failed, flagged via exitKnown rather
      // than disguised as a number.
      exitCode: run.timedOut ? 137 : run.exitCode,
      exitKnown: run.timedOut || run.exitCode !== null,
      stdout: capText(stdout, 8000), stderr: capText(stderr, 4000),
      outputs: outFiles, outputResults, timedOut: run.timedOut,
    };
  } finally {
    await docker('DELETE', `/containers/${id}?force=true`).catch(() => {});
  }
}

/** One screenshot of the habitat's own window (0.84.0): a disposable
 *  browser container on the internal sandbox-ctrl network — the
 *  only network where the backend answers to its service name —
 *  renders the route with the caller's five-minute token planted,
 *  and the PNG comes back over the same exec channel as sandbox
 *  outputs (base64 via exec, so the binary survives demux). The
 *  holder/exec split is the sandbox's: PID 1 is a root holder, the
 *  capture runs as the capture user. The container runs the DEFAULT
 *  runtime, not gVisor (D-S-2): it renders first-party UI on an
 *  internal-only network with a five-minute token; Chromium under
 *  runsc is the slow, finicky path and buys nothing here. */
async function captureScreenshot({ url, token, width, height }) {
  await ensureBrowserImage();
  const nets = await docker('GET', '/networks');
  const net = Array.isArray(nets.json) ? nets.json.find((n) => n.Name === 'sandbox-ctrl' || String(n.Name || '').endsWith('_sandbox-ctrl')) : null;
  if (!net) throw new Error('the internal sandbox-ctrl network was not found');
  const name = `shot-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9)}`;
  const create = await docker('POST', '/containers/create?name=' + encodeURIComponent(name), {
    Image: BROWSER_IMAGE,
    User: 'root',
    WorkingDir: '/work',
    Cmd: ['sleep', 'infinity'],
    Env: [`SHOT_URL=${url}`, `SHOT_TOKEN=${token}`, `SHOT_W=${width}`, `SHOT_H=${height}`, 'HOME=/tmp'],
    HostConfig: { NetworkMode: net.Name, CapDrop: ['ALL'], AutoRemove: false },
  });
  if (create.status !== 201) throw new Error(`browser container create failed (${create.status}): ${create.text}`);
  const id = create.json.Id;
  try {
    const start = await docker('POST', `/containers/${id}/start`);
    if (start.status !== 204 && start.status !== 304) throw new Error(`browser container start failed (${start.status})`);
    const runP = execIn(id, ['node', '/opt/capture/capture.mjs'], 'capture');
    runP.catch(() => { /* a timed-out capture's late failure is the container removal's business */ });
    const run = await Promise.race([runP, new Promise((resolve) => setTimeout(() => resolve(null), 100_000))]);
    if (!run) throw new Error('the capture timed out after 100 s');
    if (run.exitCode !== 0) throw new Error(`the capture script exited ${run.exitCode}`);
    const metaRes = await execIn(id, ['cat', '/work/meta.json'], 'root').catch(() => null);
    let meta = { composed: false, title: '', navError: '' };
    try { meta = { ...meta, ...JSON.parse(metaRes?.stdout ?? '') }; } catch { /* meta is a courtesy; the PNG is the product */ }
    const b64 = await execIn(id, ['base64', '-w', '0', '/work/shot.png'], 'root').catch(() => null);
    const pngBase64 = (b64?.stdout ?? '').replace(/\s+/g, '');
    if (!pngBase64 || pngBase64.length < 100) throw new Error('the capture produced no image');
    return { pngBase64, composed: meta.composed === true, title: String(meta.title ?? ''), navError: String(meta.navError ?? '') };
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
    let browserImage = 'unknown';
    try {
      const res = await docker('GET', `/images/${encodeURIComponent(BROWSER_IMAGE)}/json`);
      browserImage = res.status === 200 ? 'present' : 'MISSING';
    } catch { /* health stays up; the flag says unknown */ }
    return json(200, { ok: true, service: 'ca2-sandbox-runner', sandboxImage, browserImage, sandboxRuntime: SANDBOX_RUNTIME });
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
      // Error contract (0.79.0, F-3): 400 only for a genuinely bad
      // request, with retryable:false; anything the runner or Docker
      // failed at is a 503 the caller may retry, and every failure
      // is logged here with its detail — a bare status used to make
      // a transient indistinguishable from a rejection.
      let task = null;
      try {
        task = JSON.parse(body);
        if (typeof task.code !== 'string' || !task.code) return json(400, { ok: false, code: 'bad-request', message: 'code required', retryable: false });
        for (const name of Object.keys(task.files ?? {})) {
          if (!validHandOffName(name)) return json(400, { ok: false, code: 'bad-request', message: `invalid input file name: ${name}`, retryable: false });
        }
        for (const name of task.outputs ?? []) {
          if (!validHandOffName(name)) return json(400, { ok: false, code: 'bad-request', message: `invalid output name: ${name}`, retryable: false });
        }
        const result = await runTask(task);
        return json(200, { ok: true, ...result });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'run failed';
        console.error(`run failed (task ${typeof task?.taskId === 'string' ? task.taskId : 'unknown'}): ${message}`);
        return json(503, { ok: false, code: 'runner-error', message, retryable: true });
      }
    });
    return;
  }
  if (req.url === '/screenshot' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', async () => {
      // The F-3 error contract applies here too: 400 only for a
      // genuinely bad request; runner/Docker failures are 503s.
      try {
        const shot = JSON.parse(body);
        // The target is the habitat's own window BY CONSTRUCTION:
        // host ca2 (the backend's service name), a hash route, and
        // nothing else — no userinfo, no other host. Any port is
        // allowed because probe backends serve the same window on
        // their own ports inside the habitat.
        let u = null;
        try { u = new URL(String(shot.url ?? '')); } catch { /* falls through to the 400 */ }
        if (!u || u.protocol !== 'http:' || u.hostname !== 'ca2' || u.username || u.password || !u.hash.startsWith('#/')) {
          return json(400, { ok: false, code: 'bad-request', message: 'url must be the habitat window (http://ca2:<port>/#/<route>)', retryable: false });
        }
        if (typeof shot.token !== 'string' || shot.token.length < 10 || shot.token.length > 1024) {
          return json(400, { ok: false, code: 'bad-request', message: 'a capture token is required', retryable: false });
        }
        const width = shot.width === undefined ? 1440 : shot.width;
        const height = shot.height === undefined ? 900 : shot.height;
        if (!Number.isInteger(width) || width < 320 || width > 2560 || !Number.isInteger(height) || height < 240 || height > 1600) {
          return json(400, { ok: false, code: 'bad-request', message: 'width must be 320..2560 and height 240..1600', retryable: false });
        }
        const result = await captureScreenshot({ url: String(shot.url), token: shot.token, width, height });
        return json(200, { ok: true, ...result });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'screenshot failed';
        console.error(`screenshot failed: ${message}`);
        return json(503, { ok: false, code: 'runner-error', message, retryable: true });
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
  for (const image of [IMAGE, BROWSER_IMAGE]) {
    const res = await docker('GET', `/containers/json?all=1&filters=${encodeURIComponent(JSON.stringify({ ancestor: [image] }))}`).catch(() => null);
    if (!res || res.status !== 200 || !Array.isArray(res.json)) continue;
    for (const c of res.json) {
      await docker('DELETE', `/containers/${c.Id}?force=true`).catch(() => {});
      console.log(`reaped orphaned container ${String(c.Names?.[0] ?? c.Id).replace(/^\//, '')} (${image})`);
    }
  }
}

server.listen(PORT, '0.0.0.0', () => {
  console.log(`ca2 sandbox runner listening on ${PORT}`);
  // Heal at startup too, in the background: the common prune case
  // is fixed before the first run_code call ever arrives.
  ensureSandboxImage().catch((err) => console.error('startup sandbox-image heal failed:', err instanceof Error ? err.message : err));
  ensureBrowserImage().catch((err) => console.error('startup browser-image heal failed:', err instanceof Error ? err.message : err));
  reapOrphanSandboxes().catch(() => {});
});

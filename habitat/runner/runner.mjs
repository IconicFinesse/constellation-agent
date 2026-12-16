// CA 2.0 sandbox runner — the ONLY component that holds the Docker socket
// (P1-D2, settled 2026-12-15). The backend asks it to do exactly three
// things: run a task in a fresh disposable container, return its declared
// outputs, and tear the container down. Policy is enforced HERE, in the
// runner, not trusted to the caller:
//   - fixed sandbox image, non-root user, all capabilities dropped
//   - network: none. No keys, no L1, no host mounts — files move by
//     explicit archive hand-off (in before the run, declared outputs after)
//   - every container is removed when its run ends, whatever happened
import * as http from 'http';

const SOCK = '/var/run/docker.sock';
const IMAGE = 'ca2-sandbox:0.1.0';
const PORT = 3300;
const MAX_TIMEOUT_MS = 300_000;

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
      if (Buffer.isBuffer(body)) { req.write(body); }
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

function extractFromTar(buf, wanted) {
  const out = {};
  let off = 0;
  while (off + 512 <= buf.length) {
    const header = buf.subarray(off, off + 512);
    if (header.every((b) => b === 0)) break;
    const name = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const size = parseInt(header.subarray(124, 136).toString('utf8').replace(/\0.*$/, '').trim() || '0', 8);
    const type = String.fromCharCode(header[156]);
    const dataStart = off + 512;
    if (type === '0' || type === '\0') {
      const base = name.replace(/^\.\//, '');
      // docker archive roots entries at the requested folder's base name
      // (e.g. "work/answer.txt") — match declared outputs by suffix.
      const match = wanted.find((w) => base === w || base.endsWith('/' + w));
      if (match) out[match] = buf.subarray(dataStart, dataStart + size).toString('utf8');
    }
    off = dataStart + Math.ceil(size / 512) * 512;
  }
  return out;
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

async function runTask({ taskId, language, code, files, outputs, timeoutMs }) {
  const mainName = language === 'python' ? 'main.py' : 'main.js';
  const interpreter = language === 'python' ? 'python3' : 'node';
  const create = await docker('POST', '/containers/create?name=' + encodeURIComponent(taskId), {
    Image: IMAGE,
    User: 'sandbox',
    WorkingDir: '/work',
    Cmd: [interpreter, `/work/${mainName}`],
    HostConfig: { NetworkMode: 'none', CapDrop: ['ALL'], AutoRemove: false },
  });
  if (create.status !== 201) throw new Error(`container create failed (${create.status}): ${create.text}`);
  const id = create.json.Id;
  let exitCode = -1;
  let timedOut = false;
  try {
    const tar = buildTar({ ...(files ?? {}), [mainName]: code });
    const put = await docker('PUT', `/containers/${id}/archive?path=/work`, tar, true);
    if (put.status !== 200) throw new Error(`input hand-off failed (${put.status})`);
    const start = await docker('POST', `/containers/${id}/start`);
    if (start.status !== 204 && start.status !== 304) throw new Error(`start failed (${start.status})`);
    const cap = Math.min(typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : 120_000, MAX_TIMEOUT_MS);
    const waitPromise = docker('POST', `/containers/${id}/wait`);
    const timeoutPromise = new Promise((r) => setTimeout(() => r('timeout'), cap));
    const raced = await Promise.race([waitPromise, timeoutPromise]);
    if (raced === 'timeout') {
      timedOut = true;
      await docker('POST', `/containers/${id}/stop?t=1`).catch(() => {});
      const w = await waitPromise;
      exitCode = w.json?.StatusCode ?? 137;
    } else {
      exitCode = raced.json?.StatusCode ?? -1;
    }
    const logs = await docker('GET', `/containers/${id}/logs?stdout=true&stderr=true`, null, true);
    const { stdout, stderr } = demuxLogs(logs.buf);
    let outFiles = {};
    if (Array.isArray(outputs) && outputs.length > 0) {
      const arch = await docker('GET', `/containers/${id}/archive?path=/work`, null, true);
      if (arch.status === 200) outFiles = extractFromTar(arch.buf, outputs);
    }
    return { exitCode, stdout: stdout.slice(0, 8000), stderr: stderr.slice(0, 4000), outputs: outFiles, timedOut };
  } finally {
    await docker('DELETE', `/containers/${id}?force=true`).catch(() => {});
  }
}

const server = http.createServer(async (req, res) => {
  const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  if (req.url === '/health') return json(200, { ok: true, service: 'ca2-sandbox-runner' });
  if (req.url === '/run' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', async () => {
      try {
        const task = JSON.parse(body);
        if (typeof task.code !== 'string' || !task.code) return json(400, { ok: false, error: 'code required' });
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

server.listen(PORT, '0.0.0.0', () => console.log(`ca2 sandbox runner listening on ${PORT}`));

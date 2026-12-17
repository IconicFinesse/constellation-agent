// CA 2.0 backend service — Phase 1, Step 1: skeleton, config, auth.
// The turn loop, provider layer, and trail arrive in Steps 2–3; this step
// proves the service shape: /health public, everything under /api authenticated.
import * as http from 'http';
import * as fs from 'fs';
import * as path from 'path';
import { loadConfig } from './config';
import { isConfigured, setupPassword, verifyPassword, issueToken, verifyToken } from './auth';
import { isProviderConfigured, storeProviderKey, streamChat } from './provider';
import { TrailStore } from './trail';
import { buildPrefix, assembleMessages, IDENTITY_V1, ChatMessage } from './prefix';
import { TrailRecord, TurnEvent } from './types';
import { runTurn } from './engine';
import { SpacesStore, SPACE_ID_RE, ensureStarterSpace } from './spaces';
import { listFiles, readFileText } from './files';
import { readProfile, writeProfile } from './profile';
import { MemoryStore } from './memory';
import { SkillsStore } from './skills';
import { BenchesStore } from './starforge';
import { listSessions, loadSession } from './sessions';
import { GateBroker } from './gate';
import { ensureRepo, readVersionLog, readFileHistory, readCommit } from './versioning';
import { seedAuthoring } from './authoring';
import { ModuleHost, setActiveHost, moduleStorageRoot } from './modules';

const GATE = new GateBroker();

const L1_DIR = process.env.L1_DIR || '/l1';
const L2_DIR = process.env.L2_DIR || '/l2';

function versionMarker(): string {
  for (const rel of ['../VERSION', '../../VERSION']) {
    try { return fs.readFileSync(path.join(__dirname, rel), 'utf8').trim(); } catch { /* try next */ }
  }
  return 'unknown';
}

function shellHtml(configured: boolean): string {
  const mode = configured ? 'login' : 'setup';
  const title = configured ? 'Sign in' : 'First run — create the admin password';
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<title>Constellation Agent 2.0</title></head>
<body>
<h1>Constellation Agent 2.0</h1>
<p>Phase 1 engine skeleton. ${configured ? 'The habitat is configured.' : 'No admin password is set yet.'}</p>
<form id="f"><label>${title} <input type="password" id="pw" autocomplete="${configured ? 'current-password' : 'new-password'}"></label>
<button type="submit">${configured ? 'Sign in' : 'Set password'}</button></form>
<p id="msg"></p>
<div id="admin" style="display:none">
<h2>Provider (Synthetic)</h2>
<p id="pstat"></p>
<form id="kf"><label>API key <input type="password" id="key" autocomplete="off"></label>
<button type="submit">Save key</button></form>
<h2>Test call</h2>
<form id="tf"><label>Prompt <input type="text" id="prompt" value="Say hello in one short sentence."></label>
<button type="submit">Make one real model call</button></form>
<pre id="out"></pre>
<h2>Chat (Step 3 turn loop)</h2>
<form id="cf"><label>Message <input type="text" id="cmsg" value=""></label>
<button type="submit">Send</button></form>
<p id="cmeta"></p>
<pre id="cout"></pre>
<h2>Consent holds</h2>
<div id="holds"><p>No pending holds.</p></div>
</div>
<script>
const tok = () => localStorage.getItem('ca2-token');
async function refreshAdmin() {
  if (!tok()) return;
  document.getElementById('admin').style.display = 'block';
  const r = await fetch('/api/admin/provider', {headers: {Authorization: 'Bearer ' + tok()}});
  if (r.ok) { const d = await r.json(); document.getElementById('pstat').textContent = d.configured ? ('Configured — ' + d.host + ' / ' + d.model) : 'Not configured yet — paste your Synthetic key below. It is stored only on this server, never shown again.'; }
}
document.getElementById('kf').addEventListener('submit', async (e) => {
  e.preventDefault();
  const r = await fetch('/api/admin/provider-key', {method:'POST', headers:{'Content-Type':'application/json', Authorization: 'Bearer ' + tok()}, body: JSON.stringify({apiKey: document.getElementById('key').value})});
  document.getElementById('out').textContent = r.ok ? 'Key saved.' : 'Key refused (' + r.status + ').';
  refreshAdmin();
});
document.getElementById('tf').addEventListener('submit', async (e) => {
  e.preventDefault();
  document.getElementById('out').textContent = 'Calling…';
  const r = await fetch('/api/test/call', {method:'POST', headers:{'Content-Type':'application/json', Authorization: 'Bearer ' + tok()}, body: JSON.stringify({prompt: document.getElementById('prompt').value})});
  document.getElementById('out').textContent = JSON.stringify(await r.json(), null, 2);
});
async function pollHolds() {
  if (!tok()) return;
  const r = await fetch('/api/holds', {headers: {Authorization: 'Bearer ' + tok()}});
  if (!r.ok) return;
  const d = await r.json();
  const box = document.getElementById('holds');
  if (!d.holds.length) { box.innerHTML = '<p>No pending holds.</p>'; return; }
  box.innerHTML = '';
  for (const h of d.holds) {
    const div = document.createElement('div');
    div.textContent = h.name + ' ' + JSON.stringify(h.args) + ' — waiting since ' + new Date(h.sinceTs).toLocaleTimeString() + ' ';
    const a = document.createElement('button'); a.textContent = 'Approve';
    const dn = document.createElement('button'); dn.textContent = 'Deny';
    const decide = async (approved) => { await fetch('/api/holds/' + encodeURIComponent(h.callId) + '/decide', {method:'POST', headers:{'Content-Type':'application/json', Authorization: 'Bearer ' + tok()}, body: JSON.stringify({approved})}); pollHolds(); };
    a.onclick = () => decide(true); dn.onclick = () => decide(false);
    div.appendChild(a); div.appendChild(dn); box.appendChild(div);
  }
}
setInterval(pollHolds, 2000); pollHolds();
let chatSession = null;
document.getElementById('cf').addEventListener('submit', async (e) => {
  e.preventDefault();
  const out = document.getElementById('cout'); out.textContent = '';
  const r = await fetch('/api/chat', {method:'POST', headers:{'Content-Type':'application/json', Authorization: 'Bearer ' + tok()}, body: JSON.stringify({sessionId: chatSession, message: document.getElementById('cmsg').value})});
  const reader = r.body.getReader(); const dec = new TextDecoder(); let buf = '';
  for (;;) { const {done, value} = await reader.read(); if (done) break; buf += dec.decode(value, {stream:true});
    const frames = buf.split('\\n\\n'); buf = frames.pop();
    for (const f of frames) { if (!f.startsWith('data:')) continue; const ev = JSON.parse(f.slice(5));
      if (ev.type === 'assistant-delta') out.textContent += ev.text;
      if (ev.type === 'result') { chatSession = ev.sessionId; document.getElementById('cmeta').textContent = 'session ' + ev.sessionId + ' — outcome ' + ev.outcome; }
    } }
});
refreshAdmin();
document.getElementById('f').addEventListener('submit', async (e) => {
  e.preventDefault();
  const pw = document.getElementById('pw').value;
  const path = '${mode}' === 'setup' ? '/api/auth/setup' : '/api/auth/login';
  const r = await fetch(path, {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({password: pw})});
  const msg = document.getElementById('msg');
  if (r.ok) { const d = await r.json(); localStorage.setItem('ca2-token', d.token); msg.textContent = 'Signed in.'; refreshAdmin(); }
  else { msg.textContent = 'That did not work (' + r.status + ').'; }
});
</script>
</body></html>`;
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function bearer(req: http.IncomingMessage): string {
  const h = req.headers.authorization || '';
  if (h.startsWith('Bearer ')) return h.slice(7);
  const cookie = req.headers.cookie || '';
  const m = cookie.match(/ca2=([^;]+)/);
  return m ? m[1] : '';
}

const WINDOW_DIR = path.join(__dirname, '..', '..', 'window', 'dist');
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json',
};

export function createServer(l1Dir = L1_DIR, l2Dir = L2_DIR): http.Server {
  const cfg = loadConfig(l1Dir);
  const SPACES = new SpacesStore(l2Dir);
  const MEMORY = new MemoryStore(l2Dir);
  const SKILLS = new SkillsStore(l2Dir);
  const BENCHES = new BenchesStore(l2Dir);
  // The module host (Phase 2B Step 2): discovers modules in the image root
  // and the writable root, compiles + loads server halves, installs module
  // tools and hooks. Scan is background (the server never waits on module
  // code); the writable root is watched so a dropped-in module lights up
  // without a restart.
  const host = new ModuleHost({
    imageRoot: process.env.CA_MODULES_DIR || '/opt/ca/modules',
    writableRoot: path.join(l2Dir, 'modules'),
    l2Dir,
    cacheDir: path.join(l2Dir, '.module-cache'),
  });
  setActiveHost(host);
  void host.scan().catch((e) => console.error('module scan failed:', e));
  let watcher: fs.FSWatcher | null = null;
  try {
    fs.mkdirSync(path.join(l2Dir, 'modules'), { recursive: true });
    let watchTimer: NodeJS.Timeout | null = null;
    watcher = fs.watch(path.join(l2Dir, 'modules'), { recursive: true }, () => {
      if (watchTimer) clearTimeout(watchTimer);
      watchTimer = setTimeout(() => { void host.scan().catch((e) => console.error('module rescan failed:', e)); }, 400);
      watchTimer.unref?.();
    });
    watcher.unref(); // never hold the process open for the watch (tests!)
  } catch (e) { console.error('module watch unavailable:', e); }
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    const json = (code: number, obj: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(code, { 'Content-Type': 'application/json', ...headers });
      res.end(JSON.stringify(obj));
    };
    try {
      if (url.pathname === '/health') {
        return json(200, { ok: true, service: 'constellation-agent-2', phase: 5, phaseLabel: '5', step: 8, image: versionMarker(), authConfigured: isConfigured(l1Dir) });
      }
      if (url.pathname === '/' && req.method === 'GET') {
        // The window (Phase 2) is the front door. The Phase 1 harness stays
        // reachable at /harness until Settings (Phase 2 Step 5) absorbs its
        // functions, so no capability ever has a gap between steps.
        const index = path.join(WINDOW_DIR, 'index.html');
        if (fs.existsSync(index)) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
          return res.end(fs.readFileSync(index));
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(shellHtml(isConfigured(l1Dir)));
      }
      // /harness retired in Phase 2 Step 5: Settings + Approvals + Trail in
      // the window absorbed every harness function. The shell HTML remains
      // only as the no-window-build fallback at / above.
      if (url.pathname.startsWith('/static/') && req.method === 'GET') {
        const name = path.basename(decodeURIComponent(url.pathname.slice('/static/'.length)));
        const file = path.join(WINDOW_DIR, name);
        if (!fs.existsSync(file)) return json(404, { ok: false, error: 'static file not found' });
        // no-cache: the window's module graph changes shape across deploys
        // (files appear and retire); a heuristically cached bundle paired
        // with a changed graph is a blank page. Revalidate every load.
        res.writeHead(200, { 'Content-Type': MIME[path.extname(name)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
        return res.end(fs.readFileSync(file));
      }
      if (url.pathname === '/api/auth/setup' && req.method === 'POST') {
        const body = JSON.parse(await readBody(req)) as { password?: string };
        if (!setupPassword(l1Dir, body.password ?? '')) return json(400, { ok: false, error: 'setup refused (already configured, or password under 8 chars)' });
        const token = issueToken(l1Dir);
        return json(200, { ok: true, token }, token ? { 'Set-Cookie': `ca2=${token}; HttpOnly; Path=/; SameSite=Lax` } : {});
      }
      if (url.pathname === '/api/auth/login' && req.method === 'POST') {
        const body = JSON.parse(await readBody(req)) as { password?: string };
        if (!verifyPassword(l1Dir, body.password ?? '')) return json(401, { ok: false, error: 'invalid credentials' });
        const token = issueToken(l1Dir);
        return json(200, { ok: true, token }, token ? { 'Set-Cookie': `ca2=${token}; HttpOnly; Path=/; SameSite=Lax` } : {});
      }
      if (url.pathname.startsWith('/api/')) {
        if (!verifyToken(l1Dir, bearer(req))) return json(401, { ok: false, error: 'unauthenticated' });
        if (url.pathname === '/api/me') return json(200, { ok: true, service: 'constellation-agent-2', phase: 5, phaseLabel: '5', step: 8, model: cfg.model });
        if (url.pathname === '/api/modules' && req.method === 'GET') {
          return json(200, { ok: true, modules: host.listModules() });
        }
        if (url.pathname === '/api/admin/modules/rescan' && req.method === 'POST') {
          const modules = await host.scan();
          return json(200, { ok: true, modules });
        }
        const moduleFileMatch = /^\/api\/modules\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)\/file\/(.+)$/.exec(url.pathname);
        if (moduleFileMatch && req.method === 'GET') {
          const [, author, name, rel] = moduleFileMatch;
          const resolved = host.resolveFile(author, name, decodeURIComponent(rel));
          if (!resolved) return json(404, { ok: false, error: 'module file not found' });
          const ext = path.extname(resolved.file);
          res.writeHead(200, { 'Content-Type': MIME[ext] ?? 'text/plain; charset=utf-8' });
          return res.end(fs.readFileSync(resolved.file));
        }
        const storageMatch = /^\/api\/modules\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)\/storage(?:\/(.*))?$/.exec(url.pathname);
        if (storageMatch && req.method === 'GET') {
          // The module-storage data door (Phase 4 Step 6, D-4-7):
          // READ-ONLY, confined to the module's own module-data dir,
          // with the files door's discipline (confinement, binary
          // refusal, caps). Window code reaches it only through the
          // broker's moduleStorage().
          const [, author, name, relRaw] = storageMatch;
          const rel = decodeURIComponent(relRaw ?? '');
          const root = moduleStorageRoot(l2Dir, author, name);
          if (!fs.existsSync(root)) {
            // No storage yet: the root listing is legitimately empty,
            // but a named path under a missing root is a plain 404 —
            // never a 200 (the Step 8 acceptance battery caught the
            // shortcut answering file paths).
            return rel === '' ? json(200, { ok: true, path: '', entries: [] }) : json(404, { ok: false, error: 'storage file not found' });
          }
          const listing = listFiles(root, rel);
          if (listing) return json(200, { ok: true, ...listing });
          const file = readFileText(root, rel);
          if (!file) return json(404, { ok: false, error: 'storage file not found' });
          return json(200, { ok: true, file });
        }
        const compiledMatch = /^\/api\/modules\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)\/compiled\/(.+)$/.exec(url.pathname);
        if (compiledMatch && req.method === 'GET') {
          const [, author, name, file] = compiledMatch;
          const compiled = await host.compiledStoreFile(author, name, decodeURIComponent(file)).catch(() => null);
          if (!compiled) return json(404, { ok: false, error: 'compiled module file not found' });
          res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
          return res.end(fs.readFileSync(compiled));
        }
        if (url.pathname === '/api/admin/provider' && req.method === 'GET') {
          return json(200, { ok: true, configured: isProviderConfigured(l1Dir), host: cfg.providerHost, model: cfg.model });
        }
        if (url.pathname === '/api/admin/provider-key' && req.method === 'POST') {
          const body = JSON.parse(await readBody(req)) as { apiKey?: string };
          if (!storeProviderKey(l1Dir, body.apiKey ?? '')) return json(400, { ok: false, error: 'key refused' });
          return json(200, { ok: true, configured: true, host: cfg.providerHost });
        }
        if (url.pathname === '/api/trail' && req.method === 'GET') {
          const limit = Math.min(Number(url.searchParams.get('limit') ?? 20) || 20, 200);
          return json(200, { ok: true, records: new TrailStore(l2Dir, cfg.trailRingSize).recent(limit) });
        }
        if (url.pathname === '/api/test/call' && req.method === 'POST') {
          const body = JSON.parse(await readBody(req)) as { prompt?: string };
          const prompt = typeof body.prompt === 'string' && body.prompt.length > 0 ? body.prompt : 'Say hello in one short sentence.';
          const trail = new TrailStore(l2Dir, cfg.trailRingSize);
          const turnId = `t-${Date.now().toString(36)}-step2`;
          const sessionId = 'step2-test';
          const { systemText, digest } = buildPrefix({ identity: IDENTITY_V1, model: cfg.model, toolManifestDigest: '' });
          const startedTs = Date.now();
          const base: TrailRecord = {
            turnId, sessionId, state: 'started', startedTs, endedTs: null,
            outcome: null, model: cfg.model, iterations: 0, prefixDigest: digest, steps: [],
          };
          trail.append(base);
          try {
            const messages = assembleMessages(systemText, [{ role: 'user', content: prompt } as ChatMessage]);
            const result = await streamChat({ url: cfg.providerUrl, model: cfg.model, messages, l1Dir });
            const finished: TrailRecord = {
              ...base, state: 'finished', endedTs: Date.now(), outcome: 'answered', iterations: 1,
              steps: [{ kind: 'assistant-turn', ts: Date.now(), call: result.facts }],
            };
            trail.append(finished);
            return json(200, { ok: true, turnId, prefixDigest: digest, content: result.content, facts: result.facts });
          } catch (err) {
            const finished: TrailRecord = {
              ...base, state: 'finished', endedTs: Date.now(), outcome: 'error', iterations: 1,
              steps: [{ kind: 'turn-error', ts: Date.now(), status: err instanceof Error ? err.message : 'error' }],
            };
            trail.append(finished);
            return json(502, { ok: false, turnId, error: err instanceof Error ? err.message : 'provider call failed' });
          }
        }
        if (url.pathname === '/api/holds' && req.method === 'GET') {
          // Stable API shape for the window (Step 3 caught the raw broker
          // shape leaking through: tool/createdTs vs name/sinceTs).
          const holds = GATE.list().map((h) => ({ callId: h.callId, name: h.tool, args: h.args, sessionId: h.sessionId, sinceTs: h.createdTs, reason: h.reason }));
          return json(200, { ok: true, holds });
        }
        if (url.pathname.startsWith('/api/holds/') && url.pathname.endsWith('/decide') && req.method === 'POST') {
          const callId = decodeURIComponent(url.pathname.slice('/api/holds/'.length, -'/decide'.length));
          const body = JSON.parse(await readBody(req)) as { approved?: unknown };
          // The contract is { approved: boolean } — and a malformed body is a
          // 400, never a silent denial. (Step 4 battery caught a caller
          // sending a different shape whose undefined read as "denied":
          // an approval that silently denies is the worst failure this
          // gate can have.)
          if (typeof body.approved !== 'boolean') return json(400, { ok: false, error: 'body must be { approved: boolean }' });
          const hold = GATE.decide(callId, body.approved);
          if (!hold) return json(404, { ok: false, error: 'no such pending hold' });
          return json(200, { ok: true, callId, approved: body.approved });
        }
        if (url.pathname === '/api/sessions' && req.method === 'GET') {
          return json(200, { ok: true, sessions: listSessions(l2Dir) });
        }
        if (url.pathname.startsWith('/api/sessions/') && req.method === 'GET') {
          const id = decodeURIComponent(url.pathname.slice('/api/sessions/'.length));
          return json(200, { ok: true, session: loadSession(l2Dir, id) });
        }
        if (url.pathname === '/api/profile' && req.method === 'GET') {
          return json(200, { ok: true, profile: readProfile(l2Dir) });
        }
        if (url.pathname === '/api/profile' && req.method === 'POST') {
          const body = JSON.parse(await readBody(req)) as { displayName?: string; about?: string };
          return json(200, { ok: true, profile: writeProfile(l2Dir, { displayName: body.displayName ?? '', about: body.about ?? '' }) });
        }
        if (url.pathname === '/api/skills' && req.method === 'GET') {
          return json(200, { ok: true, skills: SKILLS.list() });
        }
        const skillMatch = url.pathname.match(/^\/api\/skills\/([^/]+)$/);
        if (skillMatch && req.method === 'GET') {
          const skill = SKILLS.read(decodeURIComponent(skillMatch[1]));
          return skill ? json(200, { ok: true, skill }) : json(404, { ok: false, error: 'skill not found' });
        }
        if (url.pathname === '/api/memory' && req.method === 'GET') {
          return json(200, { ok: true, files: MEMORY.list() });
        }
        const memoryFileMatch = url.pathname.match(/^\/api\/memory\/([^/]+)$/);
        if (memoryFileMatch && req.method === 'GET') {
          const file = MEMORY.read(decodeURIComponent(memoryFileMatch[1]));
          return file ? json(200, { ok: true, file }) : json(404, { ok: false, error: 'memory file not found' });
        }
        const memoryAddMatch = url.pathname.match(/^\/api\/memory\/([^/]+)\/entries$/);
        if (memoryAddMatch && req.method === 'POST') {
          const body = JSON.parse(await readBody(req)) as { text?: string; section?: string };
          try {
            const entry = MEMORY.addEntry(decodeURIComponent(memoryAddMatch[1]), body.text ?? '', body.section);
            return json(200, { ok: true, entry });
          } catch (err) { return json(400, { ok: false, error: err instanceof Error ? err.message : 'add failed' }); }
        }
        const memoryEntryMatch = url.pathname.match(/^\/api\/memory\/([^/]+)\/entries\/(\d+)$/);
        if (memoryEntryMatch && req.method === 'POST') {
          const body = JSON.parse(await readBody(req)) as { text?: string };
          try {
            const entry = MEMORY.editEntry(decodeURIComponent(memoryEntryMatch[1]), Number(memoryEntryMatch[2]), body.text ?? '');
            return json(200, { ok: true, entry });
          } catch (err) { return json(400, { ok: false, error: err instanceof Error ? err.message : 'edit failed' }); }
        }
        if (memoryEntryMatch && req.method === 'DELETE') {
          try {
            MEMORY.deleteEntry(decodeURIComponent(memoryEntryMatch[1]), Number(memoryEntryMatch[2]));
            return json(200, { ok: true });
          } catch (err) { return json(400, { ok: false, error: err instanceof Error ? err.message : 'delete failed' }); }
        }
        if (url.pathname === '/api/files' && req.method === 'GET') {
          const listing = listFiles(l2Dir, url.searchParams.get('path') ?? '');
          return listing ? json(200, { ok: true, ...listing }) : json(404, { ok: false, error: 'directory not found' });
        }
        if (url.pathname === '/api/files/read' && req.method === 'GET') {
          const file = readFileText(l2Dir, url.searchParams.get('path') ?? '');
          if (!file) return json(404, { ok: false, error: 'file not found' });
          if ('binary' in file) return json(200, { ok: true, path: file.path, binary: true });
          return json(200, { ok: true, ...file });
        }
        if (url.pathname === '/api/versioning/log' && req.method === 'GET') {
          const limit = Math.min(Number(url.searchParams.get('limit') ?? 20) || 20, 200);
          return json(200, { ok: true, entries: await readVersionLog(l2Dir, limit) });
        }
        if (url.pathname === '/api/versioning/file' && req.method === 'GET') {
          const rel = url.searchParams.get('path') ?? '';
          return json(200, { ok: true, entries: await readFileHistory(l2Dir, rel) });
        }
        if (url.pathname.startsWith('/api/versioning/commit/') && req.method === 'GET') {
          const detail = await readCommit(l2Dir, url.pathname.slice('/api/versioning/commit/'.length));
          return detail ? json(200, { ok: true, commit: detail }) : json(404, { ok: false, error: 'commit not found' });
        }
        // Spaces (Phase 3 Step 1): folders in the writable layer, CRUD over
        // the same auth as everything else. Writes version via noteChange.
        if (url.pathname === '/api/spaces' && req.method === 'GET') {
          return json(200, { ok: true, spaces: SPACES.list() });
        }
        if (url.pathname === '/api/spaces' && req.method === 'POST') {
          const body = JSON.parse(await readBody(req)) as { id?: string; title?: string; icon?: string; color?: string; instructions?: string };
          if (!body.id || !SPACE_ID_RE.test(body.id)) return json(400, { ok: false, error: 'id required ([a-z0-9-_], starts alphanumeric)' });
          try { return json(200, { ok: true, space: SPACES.create(body.id, body.title ?? body.id, { icon: body.icon, color: body.color, instructions: body.instructions }) }); }
          catch (err) { return json(400, { ok: false, error: err instanceof Error ? err.message : 'create failed' }); }
        }
        const spaceMatch = url.pathname.match(/^\/api\/spaces\/([a-z0-9][a-z0-9-_]*)$/);
        if (spaceMatch && req.method === 'GET') {
          const space = SPACES.read(spaceMatch[1]);
          return space ? json(200, { ok: true, space }) : json(404, { ok: false, error: 'space not found' });
        }
        if (spaceMatch && req.method === 'DELETE') {
          return SPACES.remove(spaceMatch[1]) ? json(200, { ok: true }) : json(404, { ok: false, error: 'space not found' });
        }
        if (spaceMatch && req.method === 'POST') {
          const body = JSON.parse(await readBody(req)) as { title?: string; instructions?: string };
          let space = null;
          if (typeof body.title === 'string') space = SPACES.rename(spaceMatch[1], body.title);
          if (typeof body.instructions === 'string') space = SPACES.setInstructions(spaceMatch[1], body.instructions) ?? space;
          return space ? json(200, { ok: true, space }) : json(404, { ok: false, error: 'space not found' });
        }
        const widgetMatch = url.pathname.match(/^\/api\/spaces\/([a-z0-9][a-z0-9-_]*)\/widgets\/([a-z0-9][a-z0-9-_]*)$/);
        if (widgetMatch && req.method === 'POST') {
          const body = JSON.parse(await readBody(req)) as { kind?: string; content?: string };
          if (body.kind !== 'yaml' && body.kind !== 'code') return json(400, { ok: false, error: 'kind must be yaml or code' });
          const space = SPACES.upsertWidget(widgetMatch[1], widgetMatch[2], body.kind, body.content ?? '');
          return space ? json(200, { ok: true, space }) : json(404, { ok: false, error: 'space not found' });
        }
        if (widgetMatch && req.method === 'DELETE') {
          const space = SPACES.removeWidget(widgetMatch[1], widgetMatch[2]);
          return space ? json(200, { ok: true, space }) : json(404, { ok: false, error: 'space not found' });
        }
        const orderMatch = url.pathname.match(/^\/api\/spaces\/([a-z0-9][a-z0-9-_]*)\/order$/);
        if (orderMatch && req.method === 'POST') {
          const body = JSON.parse(await readBody(req)) as { order?: string[] };
          const space = SPACES.setOrder(orderMatch[1], Array.isArray(body.order) ? body.order : []);
          return space ? json(200, { ok: true, space }) : json(404, { ok: false, error: 'space not found' });
        }
        const widgetCompiledMatch = url.pathname.match(/^\/api\/spaces\/([a-z0-9][a-z0-9-_]*)\/widgets\/([a-z0-9][a-z0-9-_]*)\/compiled$/);
        if (widgetCompiledMatch && req.method === 'GET') {
          const source = SPACES.widgetSourcePath(widgetCompiledMatch[1], widgetCompiledMatch[2]);
          if (!source) return json(404, { ok: false, error: 'code widget not found' });
          try {
            const out = await host.compileWidget(widgetCompiledMatch[1], widgetCompiledMatch[2], source);
            res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' });
            return res.end(fs.readFileSync(out));
          } catch (err) {
            return json(500, { ok: false, error: err instanceof Error ? err.message : 'widget compile failed' });
          }
        }
        const layoutMatch = url.pathname.match(/^\/api\/spaces\/([a-z0-9][a-z0-9-_]*)\/layout$/);
        if (layoutMatch && req.method === 'POST') {
          const body = JSON.parse(await readBody(req)) as { layout?: Record<string, { position?: string; size?: string }> };
          const space = SPACES.setLayout(layoutMatch[1], body.layout ?? {});
          return space ? json(200, { ok: true, space }) : json(404, { ok: false, error: 'space not found' });
        }
        if (url.pathname === '/api/benches' && req.method === 'GET') {
          return json(200, { ok: true, benches: BENCHES.list() });
        }
        if (url.pathname === '/api/benches' && req.method === 'POST') {
          const body = JSON.parse(await readBody(req)) as { title?: string };
          try {
            return json(200, { ok: true, bench: BENCHES.create(body.title ?? '') });
          } catch (err) {
            return json(400, { ok: false, error: err instanceof Error ? err.message : 'bench create failed' });
          }
        }
        const benchMatch = url.pathname.match(/^\/api\/benches\/([^/]+)$/);
        if (benchMatch && req.method === 'POST') {
          const body = JSON.parse(await readBody(req)) as { moduleId?: string | null };
          try {
            return json(200, { ok: true, bench: BENCHES.bind(benchMatch[1], body.moduleId ?? null) });
          } catch (err) {
            return json(400, { ok: false, error: err instanceof Error ? err.message : 'bind failed' });
          }
        }
        if (benchMatch && req.method === 'DELETE') {
          return BENCHES.remove(benchMatch[1]) ? json(200, { ok: true }) : json(404, { ok: false, error: 'bench not found' });
        }
        const briefMatch = url.pathname.match(/^\/api\/benches\/([^/]+)\/brief$/);
        if (briefMatch && req.method === 'GET') {
          return BENCHES.get(briefMatch[1]) ? json(200, { ok: true, brief: BENCHES.brief(briefMatch[1]) }) : json(404, { ok: false, error: 'bench not found' });
        }
        if (briefMatch && req.method === 'POST') {
          const body = JSON.parse(await readBody(req)) as { text?: string };
          try {
            BENCHES.setBrief(briefMatch[1], body.text ?? '');
            return json(200, { ok: true });
          } catch (err) {
            return json(400, { ok: false, error: err instanceof Error ? err.message : 'brief write failed' });
          }
        }
        if (url.pathname === '/api/chat' && req.method === 'POST') {
          const body = JSON.parse(await readBody(req)) as { sessionId?: string; message?: string; spaceId?: string; benchId?: string };
          if (typeof body.message !== 'string' || body.message.length === 0) return json(400, { ok: false, error: 'message required' });
          // A bench's chat is the bench's own engine session: adopt
          // the recorded session when the client doesn't name one,
          // and record the session the turn actually ran in.
          const bench = body.benchId ? BENCHES.get(body.benchId) : null;
          const sessionId = body.sessionId ?? bench?.sessionId ?? undefined;
          const ctl = new AbortController();
          // Client disconnect detection hangs off the RESPONSE, not the
          // request: in Node's server, req 'close' does not fire reliably
          // for a vanished client once the body is consumed (gauntlet G3
          // caught this — the interrupted turn answered as if nothing
          // happened). res 'close' is the dependable signal.
          res.on('close', () => ctl.abort());
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
          const emit = (ev: TurnEvent) => { try { res.write(`data: ${JSON.stringify(ev)}\n\n`); } catch { /* client gone */ } };
          const result = await runTurn(
            { cfg, l1Dir, l2Dir, gate: GATE, spaceInstructions: (id) => SPACES.instructionsFor(id), memoryFiles: () => MEMORY.allContent(), skillCatalog: () => SKILLS.catalog(), benchPriming: (id) => BENCHES.priming(id) },
            { sessionId, userText: body.message, signal: ctl.signal, emit, spaceId: body.spaceId, benchId: body.benchId },
          );
          if (bench && result.sessionId) BENCHES.setSession(bench.id, result.sessionId);
          try { res.write(`data: ${JSON.stringify({ type: 'result', ...result })}\n\n`); } catch { /* client gone */ }
          return res.end();
        }
        return json(404, { ok: false, error: 'not found (yet — later Phase 1 steps add the engine API)' });
      }
      return json(404, { ok: false, error: 'not found' });
    } catch (err) {
      return json(500, { ok: false, error: err instanceof Error ? err.message : 'internal error' });
    }
  });
  // The watcher belongs to this server: when the server closes, it closes
  // (in production the server never closes; in tests this is what lets a
  // test process exit — an inotify handle outliving its server hung the
  // in-build suite, Phase 2B Step 2).
  server.on('close', () => { try { watcher?.close(); } catch { /* already closed */ } });
  return server;
}

if (require.main === module) {
  const cfg = loadConfig(L1_DIR);
  void ensureRepo(L2_DIR); // writable-layer versioning (Phase 2B Step 1) — background, fail-isolated
  try { seedAuthoring(L2_DIR, process.env.CA_MODULES_DIR || '/opt/ca/modules'); } catch (e) { console.error('authoring kit seed failed:', e); }
  try { ensureStarterSpace(L2_DIR); } catch (e) { console.error('starter space seed failed:', e); }
  const server = createServer(L1_DIR);
  server.listen(cfg.port, '0.0.0.0', () => {
    console.log(`ca2 backend listening on ${cfg.port} (${versionMarker()}), l1=${L1_DIR} l2=${L2_DIR}`);
  });
}

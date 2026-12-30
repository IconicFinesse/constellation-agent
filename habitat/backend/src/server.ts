// CA 2.0 backend service — Phase 1, Step 1: skeleton, config, auth.
// The turn loop, provider layer, and trail arrive in Steps 2–3; this step
// proves the service shape: /health public, everything under /api authenticated.
import * as http from 'http';
import * as fs from 'fs';
import * as path from 'path';
import { loadConfig, applyProviderOverride, saveProviderOverride, readDedicatedVisionConfig } from './config';
import { isConfigured, setupPassword, verifyPassword, issueToken, verifyToken, changePassword } from './auth';
import { isProviderConfigured, storeProviderKey, streamChat } from './provider';
import { TrailStore } from './trail';
import { buildPrefix, assembleMessages, IDENTITY_V1, ChatMessage } from './prefix';
import { TrailRecord, TurnEvent, ModelCallFacts, TrailStep } from './types';
import { runTurn, compactHistory, fixedPromptEstimate } from './engine';
import type { ShellIntent } from './tools';
import { CORE_COMMANDS, commandForChat } from './commands';
import { SpacesStore, SPACE_ID_RE, ensureStarterSpace, validateSpaceYamlSchema } from './spaces';
import { readLayout, writeLayout, tileRegistry, applicationRegistry, starterLayout, setTileRegistrySource, setApplicationRegistrySource } from './dashboard';
import { setScaffoldHost } from './scaffold';
import { readPresentation, updatePresentation, setPresentationHost, PresentationError } from './presentation';
import { seedLayerRail, buildDoxContext } from './dox';
import { listFiles, readFileText, listDirConfined, readTextConfined, writeTextConfined, deleteConfined, homeSketch, writeFileText, createFolder, renamePath, copyPaths, deletePaths, readFileForEdit, collectZipEntries, resolveDownload, EDIT_MAX, setL0Root, readBinaryLayered, getL0Root } from './files';
import { imageMimeForPath, dedicatedVisionConfigured, dedicatedVisionContextWindow, VISION_DEFAULT_CONTEXT_WINDOW } from './vision';
import { createZip, readZip } from './zip';
import { readProfile, writeProfile } from './profile';
import { MemoryStore, estimateTokens } from './memory';
import { IdentityStore, IDENTITY_MAX_CHARS, seedIdentity } from './identity';
import { SkillsStore } from './skills';
import { BenchesStore } from './starforge';
import { listSessions, loadSession, loadPromptSnapshot } from './sessions';
import { GateBroker } from './gate';
import { ensureRepo, readVersionLog, readFileHistory, readCommit, noteChange, readVersionLogDetailed, readAllVersionLog, previewTravel, previewRevert, travelTo, revertCommit, type VersionScope } from './versioning';
import { kitRoot, seedSkills } from './authoring';
import { ModuleHost, setActiveHost, moduleStorageRoot } from './modules';
import { SystemLayer, normalizeProductPath, isProductChangePath } from './system-layer';

const GATE = new GateBroker();
/** Per-session turn lock (0.92.0): sessionId → token while a turn runs.
 *  One turn at a time per session — a second concurrent turn used to
 *  interleave history writes (last save wins) and lose one side's work. */
const ACTIVE_TURNS = new Map<string, string>();
const BUSY_TURN_ERROR = 'a turn is already running on this session';

// The data root holds private L2 state — config, the .service corner,
// and its working trees. The product checkout lives at <dataDir>/system.
const DATA_DIR = process.env.DATA_DIR || '/l1';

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

function readRawBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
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

export interface ServerOptions { system?: SystemLayer }

export function createServer(dataDir = DATA_DIR, options: ServerOptions = {}): http.Server {
  // The user's home folder is part of the layer's guaranteed shape
  // (Filesystem Layout Fix follow-up, 2026-12-17): every other tree is
  // created by its owning store, and brauk/ is created here so a fresh
  // or wiped layer always has it — never left to be invented ad hoc.
  try { fs.mkdirSync(path.join(dataDir, 'brauk'), { recursive: true }); } catch { /* a broken root surfaces through the stores below */ }
  // DOX integration (2026-12-17): the private layer's root AGENTS.md
  // rail, seeded once when absent and never overwritten (dox.ts).
  try { seedLayerRail(dataDir); } catch { /* the chain injection reports a missing rail honestly */ }
  const cfg = applyProviderOverride(loadConfig(dataDir), dataDir);
  // Shell intent queue (Item 5): in-memory only, polled by the window. Holds
  // validated open/run-command requests; never private state, never a data write.
  const SHELL_INTENTS: (ShellIntent & { seq: number; ts: number })[] = [];
  let shellIntentSeq = 0;
  const pushShellIntent = (intent: ShellIntent): void => {
    SHELL_INTENTS.push({ ...intent, seq: ++shellIntentSeq, ts: Date.now() });
    if (SHELL_INTENTS.length > 100) SHELL_INTENTS.splice(0, SHELL_INTENTS.length - 100);
  };
  const SPACES = new SpacesStore(dataDir, { modules: () => host.listModules() });
  const MEMORY = new MemoryStore(dataDir);
  const IDENTITY = new IdentityStore(dataDir);
  const SKILLS = new SkillsStore(dataDir);
  const BENCHES = new BenchesStore(dataDir);
  // The module host (Phase 2B Step 2): discovers modules in the image root
  // and the writable root, compiles + loads server halves, installs module
  // tools and hooks. Scan is background (the server never waits on module
  // code); the writable root is watched so a dropped-in module lights up
  // without a restart.
  const system = options.system ?? null;
  const recovery = system?.recovery === true;
  const productRoot = system && !recovery && system.hasRepo() ? system.modulesRoot : undefined;
  const legacyImageRoot = path.join(getL0Root(), 'modules');
  const imageModuleRoot = process.env.CA_MODULES_DIR || (fs.existsSync(legacyImageRoot) ? legacyImageRoot : undefined);
  const privateModuleRoot = path.join(dataDir, 'modules');
  const host = new ModuleHost({
    ...(imageModuleRoot ? { imageRoot: imageModuleRoot } : {}),
    ...(productRoot ? { productRoot } : {}),
    writableRoot: recovery ? path.join(dataDir, '.system-state', 'recovery-disabled') : privateModuleRoot,
    dataDir,
    cacheDir: path.join(dataDir, '.module-cache'),
  });
  setActiveHost(host);
  setTileRegistrySource(() => tileRegistry(host.listModules()));
  setApplicationRegistrySource(() => applicationRegistry(host.listModules()));
  setScaffoldHost(host);
  setPresentationHost(host);
  void host.scan().catch((e) => console.error('module scan failed:', e));
  let watcher: fs.FSWatcher | null = null;
  let watchTimer: NodeJS.Timeout | null = null;
  let suppressWatch = false;
  if (system) {
    system.setActivatedHook(async () => {
      suppressWatch = true;
      if (watchTimer) { clearTimeout(watchTimer); watchTimer = null; }
      await host.scan().catch((e) => console.error('post-system-activation scan failed:', e));
      const t = setTimeout(() => { suppressWatch = false; }, 600);
      t.unref?.();
    });
  }
  if (!recovery) {
    try {
      fs.mkdirSync(privateModuleRoot, { recursive: true });
      watcher = fs.watch(privateModuleRoot, { recursive: true }, () => {
        if (suppressWatch) return;
        if (watchTimer) clearTimeout(watchTimer);
        watchTimer = setTimeout(() => { if (!suppressWatch) void host.scan().catch((e) => console.error('module rescan failed:', e)); }, 400);
        watchTimer.unref?.();
      });
      watcher.unref(); // never hold the process open for the watch (tests!)
    } catch (e) { console.error('module watch unavailable:', e); }
  }
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    const json = (code: number, obj: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(code, { 'Content-Type': 'application/json', ...headers });
      res.end(JSON.stringify(obj));
    };
    try {
      if (url.pathname === '/health') {
        const systemStatus = system ? await system.status().catch(() => null) : null;
        return json(200, { ok: true, service: 'constellation-agent-2', phase: 5, phaseLabel: '5', step: 8, image: versionMarker(), authConfigured: isConfigured(dataDir), recovery, system: systemStatus ? { state: systemStatus.state, version: systemStatus.version, liveCommit: systemStatus.liveCommit, seededCommit: systemStatus.seededCommit, targetCommit: systemStatus.targetCommit, localCommits: systemStatus.localCommits } : null });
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
        return res.end(shellHtml(isConfigured(dataDir)));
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
        if (!setupPassword(dataDir, body.password ?? '')) return json(400, { ok: false, error: 'setup refused (already configured, or password under 8 chars)' });
        const token = issueToken(dataDir);
        return json(200, { ok: true, token }, token ? { 'Set-Cookie': `ca2=${token}; HttpOnly; Path=/; SameSite=Lax` } : {});
      }
      if (url.pathname === '/api/auth/login' && req.method === 'POST') {
        const body = JSON.parse(await readBody(req)) as { password?: string };
        if (!verifyPassword(dataDir, body.password ?? '')) return json(401, { ok: false, error: 'invalid credentials' });
        const token = issueToken(dataDir);
        return json(200, { ok: true, token }, token ? { 'Set-Cookie': `ca2=${token}; HttpOnly; Path=/; SameSite=Lax` } : {});
      }
      if (url.pathname.startsWith('/api/')) {
        if (!verifyToken(dataDir, bearer(req))) return json(401, { ok: false, error: 'unauthenticated' });
        if (url.pathname === '/api/me') return json(200, { ok: true, service: 'constellation-agent-2', phase: 5, phaseLabel: '5', step: 8, model: cfg.model });
        if (url.pathname === '/api/modules' && req.method === 'GET') {
          return json(200, { ok: true, modules: host.listModules() });
        }
        if (url.pathname === '/api/shell/intents' && req.method === 'GET') {
          const since = Math.max(0, Math.floor(Number(url.searchParams.get('since') ?? 0) || 0));
          return json(200, { ok: true, seq: shellIntentSeq, intents: SHELL_INTENTS.filter((i) => i.seq > since) });
        }
        if (url.pathname === '/api/admin/modules/rescan' && req.method === 'POST') {
          const modules = await host.scan();
          return json(200, { ok: true, modules });
        }
        // Constellation OS Item 6: non-destructive Presentation & Integration
        // editing for private L2 modules. The segments are decoded and
        // validated by presentation.ts (safe identifiers, never `_core`, no
        // traversal); only presentation booleans in module.yaml change.
        const modulePresentationMatch = /^\/api\/admin\/modules\/([^/]+)\/([^/]+)\/presentation$/.exec(url.pathname);
        if (modulePresentationMatch && (req.method === 'GET' || req.method === 'POST')) {
          let author: string;
          let name: string;
          try {
            author = decodeURIComponent(modulePresentationMatch[1]);
            name = decodeURIComponent(modulePresentationMatch[2]);
          } catch {
            return json(400, { ok: false, error: 'invalid module path encoding' });
          }
          try {
            if (req.method === 'GET') {
              return json(200, { ok: true, ...readPresentation(dataDir, author, name) });
            }
            let patch: unknown;
            try {
              patch = JSON.parse(await readBody(req));
            } catch {
              return json(400, { ok: false, error: 'body must be valid JSON' });
            }
            const updated = await updatePresentation(dataDir, author, name, patch);
            return json(200, {
              ok: true,
              ...updated.presentation,
              module: updated.module,
              loaded: updated.module?.status === 'loaded',
            });
          } catch (err) {
            if (err instanceof PresentationError) return json(err.status, { ok: false, error: err.message });
            return json(500, { ok: false, error: err instanceof Error ? err.message : 'presentation request failed' });
          }
        }
        // Fidelity Step 6: remove a writable-layer module (v1 admin's
        // Remove action). Admin hands only — the segments are single
        // path components by the charset, the directory must exist in
        // the private layer, and the removal is itself a versioned
        // change in the layer record. Image-layer modules are not
        // removable from here (they ship in the image).
        const moduleDeleteMatch = /^\/api\/admin\/modules\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)$/.exec(url.pathname);
        if (moduleDeleteMatch && req.method === 'DELETE') {
          const [, author, name] = moduleDeleteMatch;
          const dir = path.join(dataDir, 'modules', author, name);
          if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return json(404, { ok: false, error: 'module not found in the private layer' });
          await fs.promises.rm(dir, { recursive: true, force: true });
          noteChange(dataDir, `modules/${author}/${name}`, 'module removed via admin');
          const modules = await host.scan();
          return json(200, { ok: true, modules });
        }
        const moduleFileMatch = /^\/api\/modules\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)\/file\/(.+)$/.exec(url.pathname);
        if (moduleFileMatch && req.method === 'GET') {
          const [, author, name, rel] = moduleFileMatch;
          const resolved = host.resolveFile(author, name, decodeURIComponent(rel));
          if (!resolved) return json(404, { ok: false, error: 'module file not found' });
          const ext = path.extname(resolved.file);
          res.writeHead(200, { 'Content-Type': MIME[ext] ?? 'text/plain; charset=utf-8', 'Cache-Control': 'no-cache' });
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
          const root = moduleStorageRoot(dataDir, author, name);
          if (!fs.existsSync(root)) {
            // No storage yet: the root listing is legitimately empty,
            // but a named path under a missing root is a plain 404 —
            // never a 200 (the Step 8 acceptance battery caught the
            // shortcut answering file paths).
            return rel === '' ? json(200, { ok: true, path: '', entries: [] }) : json(404, { ok: false, error: 'storage file not found' });
          }
          const listing = listDirConfined(root, rel);
          if (listing) return json(200, { ok: true, ...listing });
          const file = readTextConfined(root, rel);
          if (!file) return json(404, { ok: false, error: 'storage file not found' });
          return json(200, { ok: true, file });
        }
        const kvMatch = /^\/api\/modules\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)\/kv\/([^/]+)$/.exec(url.pathname);
        if (kvMatch && (req.method === 'GET' || req.method === 'PUT' || req.method === 'DELETE')) {
          // Per-module key-value state (0.78.0): the window half's one
          // persistence door, behind host.storage. A purpose-built core
          // API — the Phase 4 storage door above stays read-only; this
          // is keys + JSON values in the module's own kv/ corner of
          // module-data, never a general file write. The key pattern
          // and the 64 KB value cap are the documented contract
          // (module-contract.md).
          const [, author, name, keyRaw] = kvMatch;
          const key = decodeURIComponent(keyRaw);
          if (!/^[a-z0-9][a-z0-9._-]*$/.test(key) || key.length > 128) return json(400, { ok: false, error: 'invalid key (lowercase letters, digits, . _ -; at most 128 chars)' });
          const root = moduleStorageRoot(dataDir, author, name);
          const rel = `kv/${key}.json`;
          if (req.method === 'GET' && !fs.existsSync(root)) return json(404, { ok: false, error: 'key not found' });
          if (req.method === 'DELETE' && !fs.existsSync(root)) return json(200, { ok: true });
          if (req.method === 'GET') {
            const file = readTextConfined(root, rel);
            if (!file || 'binary' in file) return json(404, { ok: false, error: 'key not found' });
            try { return json(200, { ok: true, value: JSON.parse(file.content ?? 'null') as unknown }); }
            catch { return json(500, { ok: false, error: 'stored value is not valid JSON' }); }
          }
          if (req.method === 'PUT') {
            const raw = await readBody(req);
            let value: unknown;
            try { value = (JSON.parse(raw) as { value?: unknown }).value; } catch { return json(400, { ok: false, error: 'body must be JSON {value}' }); }
            const serialized = JSON.stringify(value ?? null);
            if (serialized.length > 65_536) return json(413, { ok: false, error: 'value too large (64 KB serialized cap)' });
            fs.mkdirSync(path.join(root, 'kv'), { recursive: true });
            if (!writeTextConfined(root, rel, serialized)) return json(400, { ok: false, error: 'key escapes the module storage' });
            return json(200, { ok: true });
          }
          deleteConfined(root, rel);
          return json(200, { ok: true });
        }
        const compiledMatch = /^\/api\/modules\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)\/compiled\/(.+)$/.exec(url.pathname);
        if (compiledMatch && req.method === 'GET') {
          const [, author, name, file] = compiledMatch;
          const compiled = await host.compiledStoreFile(author, name, decodeURIComponent(file)).catch(() => null);
          if (!compiled) return json(404, { ok: false, error: 'compiled module file not found' });
          // no-cache, like the static route: a deploy must never leave a
          // browser running the previous build's module code (the 0.44.1
          // verification caught exactly that staleness).
          res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' });
          return res.end(fs.readFileSync(compiled));
        }
        // Chat images (0.85.0): serve an image from the layered files
        // so the chat can SHOW what the model sees — tool-result
        // images (screenshots, view_image) and the user's own image
        // attachments. Behind the same auth as everything here; the
        // browser's <img> rides the login cookie. Images only, by
        // extension; the read is confined by the layered door, and
        // the cap is a display cap (25 MB), not the model's 5 MB.
        const imageMatch = /^\/api\/image\/(.+)$/.exec(url.pathname);
        if (imageMatch && req.method === 'GET') {
          const rel = decodeURIComponent(imageMatch[1]);
          const mime = imageMimeForPath(rel);
          if (!mime) return json(400, { ok: false, error: 'not an image path' });
          const buf = readBinaryLayered(dataDir, rel, 25_000_000);
          if (!buf) return json(404, { ok: false, error: 'image not found' });
          res.writeHead(200, { 'Content-Type': mime, 'Content-Length': buf.length, 'Cache-Control': 'no-cache' });
          return res.end(buf);
        }
        // Dedicated vision status (0.107.0): the effective backend view of
        // the four Model Manager keys; no secrets. Read fresh from L2 so a
        // save is visible before the next turn runs.
        if (url.pathname === '/api/admin/vision' && req.method === 'GET') {
          const d = readDedicatedVisionConfig(dataDir);
          let providerHost = cfg.providerHost;
          if (d.visionProviderUrl) {
            try { providerHost = new URL(d.visionProviderUrl).host; } catch { /* keep main host label */ }
          }
          const configured = dedicatedVisionConfigured(d);
          return json(200, {
            ok: true,
            mainVision: cfg.vision,
            dedicated: {
              enabled: d.visionEnabled,
              configured,
              model: d.visionModel,
              providerHost,
              contextWindow: dedicatedVisionContextWindow(d),
              defaultContextWindow: VISION_DEFAULT_CONTEXT_WINDOW,
            },
            active: !cfg.vision && configured,
          });
        }
        if (url.pathname === '/api/admin/provider' && req.method === 'GET') {
          return json(200, { ok: true, configured: isProviderConfigured(dataDir), host: cfg.providerHost, model: cfg.model, providerUrl: cfg.providerUrl, vision: cfg.vision, contextWindow: cfg.contextWindow });
        }
        // Provider config (Fidelity Step 8): endpoint + model become
        // editable in Settings. The values persist as a service-corner
        // override (L1's config.json stays Brauk's) and take effect on
        // the live config immediately — the chat handler reads this
        // same cfg object every turn.
        if (url.pathname === '/api/admin/provider-config' && req.method === 'POST') {
          const body = JSON.parse(await readBody(req)) as { providerUrl?: string; model?: string; vision?: boolean; contextWindow?: number };
          const patch: { providerUrl?: string; model?: string; vision?: boolean; contextWindow?: number } = {};
          if (body.providerUrl !== undefined) {
            if (typeof body.providerUrl !== 'string' || body.providerUrl.length > 500) return json(400, { ok: false, error: 'providerUrl must be a string under 500 chars' });
            try {
              const u = new URL(body.providerUrl);
              if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('scheme');
            } catch { return json(400, { ok: false, error: 'providerUrl must be a valid http(s) URL' }); }
            patch.providerUrl = body.providerUrl;
          }
          if (body.model !== undefined) {
            if (typeof body.model !== 'string' || !body.model.trim() || body.model.length > 200) return json(400, { ok: false, error: 'model must be a non-empty string under 200 chars' });
            patch.model = body.model.trim();
          }
          if (body.vision !== undefined) {
            if (typeof body.vision !== 'boolean') return json(400, { ok: false, error: 'vision must be a boolean' });
            patch.vision = body.vision;
          }
          if (body.contextWindow !== undefined) {
            if (typeof body.contextWindow !== 'number' || !Number.isInteger(body.contextWindow) || body.contextWindow < 0 || body.contextWindow > 10_000_000) return json(400, { ok: false, error: 'contextWindow must be an integer between 0 and 10000000 (0 disables compaction)' });
            patch.contextWindow = body.contextWindow;
          }
          if (!Object.keys(patch).length) return json(400, { ok: false, error: 'nothing to change' });
          saveProviderOverride(dataDir, patch);
          if (patch.providerUrl) { cfg.providerUrl = patch.providerUrl; try { cfg.providerHost = new URL(patch.providerUrl).host; } catch { /* validated above */ } }
          if (patch.model) cfg.model = patch.model;
          if (patch.vision !== undefined) cfg.vision = patch.vision;
          if (patch.contextWindow !== undefined) cfg.contextWindow = patch.contextWindow;
          return json(200, { ok: true, host: cfg.providerHost, model: cfg.model, providerUrl: cfg.providerUrl, vision: cfg.vision, contextWindow: cfg.contextWindow });
        }
        // Password change (Fidelity Step 8): verifies the current
        // password, rotates the token secret — every session signs
        // out, including this one (v1's standing behavior).
        if (url.pathname === '/api/auth/change-password' && req.method === 'POST') {
          const body = JSON.parse(await readBody(req)) as { currentPassword?: string; newPassword?: string };
          const r = changePassword(dataDir, body.currentPassword ?? '', body.newPassword ?? '');
          return r.ok ? json(200, { ok: true }) : json(400, { ok: false, error: r.error });
        }
        if (url.pathname === '/api/admin/provider-key' && req.method === 'POST') {
          const body = JSON.parse(await readBody(req)) as { apiKey?: string };
          if (!storeProviderKey(dataDir, body.apiKey ?? '')) return json(400, { ok: false, error: 'key refused' });
          return json(200, { ok: true, configured: true, host: cfg.providerHost });
        }
        if (url.pathname === '/api/trail' && req.method === 'GET') {
          const limit = Math.min(Number(url.searchParams.get('limit') ?? 20) || 20, cfg.trailRingSize);
          return json(200, { ok: true, records: new TrailStore(dataDir, cfg.trailRingSize).recent(limit) });
        }
        if (url.pathname === '/api/test/call' && req.method === 'POST') {
          const body = JSON.parse(await readBody(req)) as { prompt?: string };
          const prompt = typeof body.prompt === 'string' && body.prompt.length > 0 ? body.prompt : 'Say hello in one short sentence.';
          const trail = new TrailStore(dataDir, cfg.trailRingSize);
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
            const result = await streamChat({ url: cfg.providerUrl, model: cfg.model, messages, dataDir });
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
        // Slash commands (0.101.0): the catalog the composer palette renders.
        // The window never hard-codes command names — it renders this list.
        if (url.pathname === '/api/commands' && req.method === 'GET') {
          return json(200, { ok: true, commands: CORE_COMMANDS });
        }
        if (url.pathname === '/api/sessions' && req.method === 'GET') {
          return json(200, { ok: true, sessions: listSessions(dataDir) });
        }
        const promptMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)\/prompt$/);
        if (promptMatch && req.method === 'GET') {
          const snapshot = loadPromptSnapshot(dataDir, decodeURIComponent(promptMatch[1]));
          return snapshot
            ? json(200, { ok: true, prompt: snapshot })
            : json(404, { ok: false, error: 'no prompt snapshot for that session yet' });
        }
        // Session usage (0.93.0): what the footer needs — the last recorded
        // model-call facts (ttft, generation, prompt/cached/completion) and
        // the last finished record's total tokens, beside the configured
        // context window. Nulls are honest: nothing recorded yet.
        const usageMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)\/usage$/);
        if (usageMatch && req.method === 'GET') {
          const sid = decodeURIComponent(usageMatch[1]);
          const records = new TrailStore(dataDir, cfg.trailRingSize).recent(cfg.trailRingSize).filter((r) => r.sessionId === sid);
          let lastCall: ModelCallFacts | null = null;
          let lastTokens: number | null = null;
          let lastModel = cfg.model;
          let lastContextWindow = cfg.contextWindow;
          let turns = 0;
          for (const r of records) {
            if (r.state !== 'finished') continue;
            turns++;
            if (typeof r.tokens === 'number') lastTokens = r.tokens;
            for (const s of r.steps) {
              if (s.kind === 'assistant-turn' && s.call) {
                lastCall = s.call;
                if (typeof s.model === 'string') lastModel = s.model;
                if (typeof s.contextWindow === 'number') lastContextWindow = s.contextWindow;
              }
            }
          }
          return json(200, { ok: true, sessionId: sid, model: lastModel, contextWindow: lastContextWindow, turns, lastTokens, lastCall });
        }
        // /compact (0.101.0): force the compaction path now — the same
        // compactHistory() the turn loop uses, with the threshold ratios
        // bypassed. The stored history is never rewritten; a typed marker
        // is appended and saved atomically. Returns the note the window shows.
        const compactMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)\/compact$/);
        if (compactMatch && req.method === 'POST') {
          const sid = decodeURIComponent(compactMatch[1]);
          const session = loadSession(dataDir, sid);
          if (!session.history.length) return json(200, { ok: true, changed: false, note: 'nothing to compact — this session has no history yet' });
          const steps: TrailStep[] = [];
          const r = await compactHistory({ cfg, dataDir, chatFn: streamChat, fixedEstimate: fixedPromptEstimate(cfg.model) }, session, steps, { force: true });
          const hooks = steps.filter((s) => s.kind === 'hook');
          const commitErr = hooks.find((h) => h.hook === 'commit' && h.status === 'error');
          if (commitErr) return json(200, { ok: false, changed: false, error: commitErr.note ?? 'the compaction call failed' });
          if (!r.changed) return json(200, { ok: true, changed: false, note: `nothing to compact yet — the history is ${session.history.length} message(s) and nothing sits past the protected tail` });
          const parts = hooks.filter((h) => h.status === 'ok' && (h.hook === 'commit' || h.hook === 'elide' || h.hook === 'elide-tail')).map((h) => h.note ?? h.hook);
          return json(200, { ok: true, changed: true, note: parts.join(' · ') || 'compacted', tokensEstimate: r.est });
        }
        if (url.pathname.startsWith('/api/sessions/') && req.method === 'GET') {
          const id = decodeURIComponent(url.pathname.slice('/api/sessions/'.length));
          return json(200, { ok: true, session: loadSession(dataDir, id) });
        }
        if (url.pathname === '/api/profile' && req.method === 'GET') {
          return json(200, { ok: true, profile: readProfile(dataDir) });
        }
        if (url.pathname === '/api/profile' && req.method === 'POST') {
          const body = JSON.parse(await readBody(req)) as { displayName?: string; handle?: string; about?: string; welcomeHidden?: boolean };
          return json(200, { ok: true, profile: writeProfile(dataDir, body) });
        }
        if (url.pathname === '/api/identity' && req.method === 'GET') {
          return json(200, { ok: true, files: IDENTITY.all(), maxChars: IDENTITY_MAX_CHARS });
        }
        const identityMatch = url.pathname.match(/^\/api\/identity\/(soul|user)$/);
        if (identityMatch && req.method === 'POST') {
          const body = JSON.parse(await readBody(req)) as { content?: unknown };
          if (typeof body.content !== 'string') return json(400, { ok: false, error: 'content must be text' });
          try {
            return json(200, { ok: true, file: IDENTITY.write(identityMatch[1] as 'soul' | 'user', body.content), maxChars: IDENTITY_MAX_CHARS });
          } catch (err) {
            return json(400, { ok: false, error: err instanceof Error ? err.message : 'identity write failed' });
          }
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
        // Topic-file creation (Fidelity Step 9): the Atlas's creator
        // form. A slug becomes <slug>.transient.include.md.
        if (url.pathname === '/api/memory/files' && req.method === 'POST') {
          const body = JSON.parse(await readBody(req)) as { name?: string };
          try {
            const name = MEMORY.createFile(body.name ?? '');
            return json(200, { ok: true, name });
          } catch (err) { return json(400, { ok: false, error: err instanceof Error ? err.message : 'create failed' }); }
        }
        // Condense (Fidelity Step 9, D-F-3): ONE one-shot model call
        // that drafts a shorter version of a memory entry. The key
        // never leaves the core; NOTHING is written here — the Atlas
        // shows the draft beside the original and the write, if any,
        // rides the ordinary entry endpoints on Brauk's pick.
        if (url.pathname === '/api/memory/condense' && req.method === 'POST') {
          const body = JSON.parse(await readBody(req)) as { text?: string };
          const text = typeof body.text === 'string' ? body.text.trim() : '';
          if (!text) return json(400, { ok: false, error: 'text is required' });
          if (text.length > 8000) return json(400, { ok: false, error: 'text too long to condense in one call' });
          if (!isProviderConfigured(dataDir)) return json(400, { ok: false, error: 'no provider key is stored — condense needs the model' });
          const system = 'You condense memory entries for a personal AI agent. Rewrite the entry the user gives you as a single line, as short as you can make it WITHOUT losing any fact, name, date, number, or decision. Cut wording, never content. Keep the entry\'s own voice and any bullet-free plain style. Reply with ONLY the condensed line — no preamble, no quotes, no explanation.';
          try {
            const result = await streamChat({ url: cfg.providerUrl, model: cfg.model, messages: assembleMessages(system, [{ role: 'user', content: text } as ChatMessage]), dataDir });
            const draft = result.content.trim().split('\n')[0]?.trim() ?? '';
            if (!draft) return json(502, { ok: false, error: 'the model returned an empty draft' });
            return json(200, { ok: true, draft, originalTokens: estimateTokens(text), draftTokens: estimateTokens(draft) });
          } catch (err) {
            return json(502, { ok: false, error: err instanceof Error ? err.message : 'condense call failed' });
          }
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
          const listing = listFiles(dataDir, url.searchParams.get('path') ?? '');
          return listing ? json(200, { ok: true, ...listing }) : json(404, { ok: false, error: 'directory not found' });
        }
        if (url.pathname === '/api/files/read' && req.method === 'GET') {
          const rel = url.searchParams.get('path') ?? '';
          if (url.searchParams.get('edit') === '1') {
            const file = readFileForEdit(dataDir, rel);
            if (!file) return json(404, { ok: false, error: 'file not found' });
            if ('binary' in file) return json(200, { ok: true, path: file.path, binary: true });
            return json(200, { ok: true, ...file });
          }
          const file = readFileText(dataDir, rel);
          if (!file) return json(404, { ok: false, error: 'file not found' });
          if ('binary' in file) return json(200, { ok: true, path: file.path, binary: true });
          return json(200, { ok: true, ...file });
        }
        // File-manager writes (Fidelity Step 7, D-F-1): Brauk's hands in
        // the UI, admin auth like everything here, confined to the layers by
        // files.ts, and versioned when they land in a tracked tree.
        if (url.pathname === '/api/files/write' && req.method === 'POST') {
          const body = JSON.parse(await readBody(req)) as { path?: string; content?: string };
          if (!body.path || typeof body.content !== 'string') return json(400, { ok: false, error: 'path and content are required' });
          if (Buffer.byteLength(body.content, 'utf8') > EDIT_MAX) return json(400, { ok: false, error: 'file is over the 1 MB editing limit' });
          const productPath = normalizeProductPath(body.path);
          if (productPath) {
            if (!system || system.recovery) return json(400, { ok: false, error: 'editable system layer unavailable' });
            try {
              const out = await system.editChangeset([{ path: productPath, content: body.content }], `files: save ${productPath}`);
              return json(200, { ok: true, commit: out.commit });
            } catch (err) { return json(400, { ok: false, error: err instanceof Error ? err.message : 'system edit refused' }); }
          }
          const r = writeFileText(dataDir, body.path, body.content);
          if (!r.ok) return json(400, { ok: false, error: r.error });
          noteChange(dataDir, body.path, 'files: save');
          return json(200, { ok: true });
        }
        if (url.pathname === '/api/files/mkdir' && req.method === 'POST') {
          const body = JSON.parse(await readBody(req)) as { path?: string };
          if (!body.path) return json(400, { ok: false, error: 'path is required' });
          const r = createFolder(dataDir, body.path);
          if (!r.ok) return json(400, { ok: false, error: r.error });
          noteChange(dataDir, body.path, 'files: new folder');
          return json(200, { ok: true });
        }
        if (url.pathname === '/api/files/rename' && req.method === 'POST') {
          const body = JSON.parse(await readBody(req)) as { from?: string; to?: string };
          if (!body.from || !body.to) return json(400, { ok: false, error: 'from and to are required' });
          const r = renamePath(dataDir, body.from, body.to);
          if (!r.ok) return json(400, { ok: false, error: r.error });
          noteChange(dataDir, body.to, 'files: rename');
          noteChange(dataDir, body.from, 'files: rename');
          return json(200, { ok: true });
        }
        if (url.pathname === '/api/files/copy' && req.method === 'POST') {
          const body = JSON.parse(await readBody(req)) as { from?: string[]; toDir?: string };
          if (!Array.isArray(body.from) || !body.from.length || typeof body.toDir !== 'string') return json(400, { ok: false, error: 'from[] and toDir are required' });
          const r = copyPaths(dataDir, body.from, body.toDir);
          if (!r.ok) return json(400, { ok: false, error: r.error });
          noteChange(dataDir, body.toDir, 'files: copy');
          return json(200, { ok: true });
        }
        if (url.pathname === '/api/files/delete' && req.method === 'POST') {
          const body = JSON.parse(await readBody(req)) as { paths?: string[] };
          if (!Array.isArray(body.paths) || !body.paths.length) return json(400, { ok: false, error: 'paths[] is required' });
          const productChanges: { path: string; content: null }[] = [];
          const privatePaths: string[] = [];
          for (const p of body.paths) {
            const productPath = normalizeProductPath(p);
            if (productPath) productChanges.push({ path: productPath, content: null });
            else privatePaths.push(p);
          }
          if (productChanges.length) {
            if (!system || system.recovery) return json(400, { ok: false, error: 'editable system layer unavailable' });
            try { await system.editChangeset(productChanges, `files: delete ${productChanges.map((c) => c.path).join(', ')}`); }
            catch (err) { return json(400, { ok: false, error: err instanceof Error ? err.message : 'system delete refused' }); }
          }
          if (privatePaths.length) {
            const r = deletePaths(dataDir, privatePaths);
            if (!r.ok) return json(400, { ok: false, error: r.error });
            for (const p of privatePaths) noteChange(dataDir, p, 'files: delete');
          }
          return json(200, { ok: true });
        }
        if (url.pathname === '/api/files/download' && req.method === 'GET') {
          const rel = url.searchParams.get('path') ?? '';
          const resolved = resolveDownload(dataDir, rel);
          if (!resolved) return json(404, { ok: false, error: 'not found' });
          const { abs: target, isDir, name } = resolved;
          if (!isDir) {
            res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${name.replace(/"/g, '')}"`, 'Cache-Control': 'no-cache' });
            return res.end(fs.readFileSync(target));
          }
          let entries: ReturnType<typeof collectZipEntries>;
          try { entries = collectZipEntries(dataDir, rel); } catch (err) { return json(400, { ok: false, error: err instanceof Error ? err.message : 'zip failed' }); }
          if (!entries) return json(404, { ok: false, error: 'not found' });
          res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${name.replace(/"/g, '')}.zip"`, 'Cache-Control': 'no-cache' });
          return res.end(createZip(entries));
        }
        if (url.pathname === '/api/system/status' && req.method === 'GET') {
          if (!system) return json(503, { ok: false, error: 'editable system layer unavailable' });
          return json(200, { ok: true, status: await system.status() });
        }
        if (url.pathname === '/api/system/diff' && req.method === 'GET') {
          if (!system) return json(503, { ok: false, error: 'editable system layer unavailable' });
          const scope = url.searchParams.get('scope') === 'local' ? 'local' : 'release';
          const diff = await system.diff(scope, url.searchParams.get('module') ?? undefined);
          return diff ? json(200, { ok: true, ...diff }) : json(404, { ok: false, error: 'diff unavailable' });
        }
        if (url.pathname === '/api/system/request-update' && req.method === 'POST') {
          if (!system || system.recovery) return json(503, { ok: false, error: 'editable system layer unavailable' });
          try { return json(200, { ok: true, status: await system.requestUpdate() }); }
          catch (err) { return json(400, { ok: false, error: err instanceof Error ? err.message : 'request failed' }); }
        }
        if (url.pathname === '/api/system/defer-update' && req.method === 'POST') {
          if (!system || system.recovery) return json(503, { ok: false, error: 'editable system layer unavailable' });
          try { return json(200, { ok: true, status: await system.deferUpdate() }); }
          catch (err) { return json(400, { ok: false, error: err instanceof Error ? err.message : 'defer failed' }); }
        }
        if (url.pathname === '/api/system/take-shipped' && req.method === 'POST') {
          if (!system || system.recovery) return json(503, { ok: false, error: 'editable system layer unavailable' });
          const body = JSON.parse(await readBody(req)) as { path?: string };
          try { return json(200, { ok: true, result: await system.takeShippedModule(body.path) }); }
          catch (err) { return json(400, { ok: false, error: err instanceof Error ? err.message : 'take shipped failed' }); }
        }
        if (url.pathname === '/api/system/reset-module' && req.method === 'POST') {
          if (!system) return json(503, { ok: false, error: 'editable system layer unavailable' });
          const body = JSON.parse(await readBody(req)) as { path?: string };
          try { return json(200, { ok: true, result: await system.resetModule(body.path) }); }
          catch (err) { return json(400, { ok: false, error: err instanceof Error ? err.message : 'reset failed' }); }
        }
        if (url.pathname === '/api/system/reset-all' && req.method === 'POST') {
          if (!system) return json(503, { ok: false, error: 'editable system layer unavailable' });
          try { return json(200, { ok: true, result: await system.resetAllProduct() }); }
          catch (err) { return json(400, { ok: false, error: err instanceof Error ? err.message : 'reset failed' }); }
        }
        if (url.pathname === '/api/system/export' && req.method === 'GET') {
          if (!system) return json(503, { ok: false, error: 'editable system layer unavailable' });
          try {
            const bundle = await system.exportBundle();
            res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="ca2-product.bundle"', 'Cache-Control': 'no-cache' });
            return res.end(bundle);
          } catch (err) { return json(400, { ok: false, error: err instanceof Error ? err.message : 'export refused' }); }
        }
        if (url.pathname === '/api/versioning/log' && req.method === 'GET') {
          const limit = Math.min(Number(url.searchParams.get('limit') ?? 20) || 20, 200);
          const scopeParam = url.searchParams.get('scope');
          const scope: VersionScope | null = scopeParam === 'system' || scopeParam === 'private' ? scopeParam : null;
          if (url.searchParams.get('detailed') === '1') {
            if (scopeParam === 'all') return json(200, { ok: true, entries: await readAllVersionLog(dataDir, limit) });
            return json(200, { ok: true, entries: await readVersionLogDetailed(dataDir, limit, scope ?? 'private') });
          }
          return json(200, { ok: true, entries: await readVersionLog(dataDir, limit, scope ?? 'private') });
        }
        // Time Travel operations (Fidelity Step 7, D-F-2): previews are
        // reads; travel and revert are admin actions executed here —
        // travel hard-resets with the old head preserved, revert lands
        // as a new commit. Both rescan modules afterwards: the world
        // they describe may have changed under the window.
        if (url.pathname === '/api/versioning/preview-travel' && req.method === 'GET') {
          const scope: VersionScope = url.searchParams.get('scope') === 'system' ? 'system' : 'private';
          const preview = await previewTravel(dataDir, url.searchParams.get('hash') ?? '', scope);
          return preview ? json(200, { ok: true, preview }) : json(404, { ok: false, error: 'commit not found' });
        }
        if (url.pathname === '/api/versioning/preview-revert' && req.method === 'GET') {
          const scope: VersionScope = url.searchParams.get('scope') === 'system' ? 'system' : 'private';
          const preview = await previewRevert(dataDir, url.searchParams.get('hash') ?? '', scope);
          return preview ? json(200, { ok: true, preview }) : json(404, { ok: false, error: 'commit not found' });
        }
        if (url.pathname === '/api/versioning/travel' && req.method === 'POST') {
          const body = JSON.parse(await readBody(req)) as { hash?: string; scope?: string };
          const scope: VersionScope = body.scope === 'system' ? 'system' : 'private';
          let r: { ok: boolean; head?: string; preservedHead?: string | null; error?: string };
          if (scope === 'system') {
            if (!system) return json(503, { ok: false, error: 'editable system layer unavailable' });
            try { const out = await system.timeTravelProduct(body.hash ?? ''); r = { ok: true, ...out }; }
            catch (err) { r = { ok: false, error: err instanceof Error ? err.message : 'travel refused' }; }
          } else r = await travelTo(dataDir, body.hash ?? '', scope);
          if (!r.ok) return json(400, { ok: false, error: r.error });
          await host.scan().catch(() => undefined);
          return json(200, { ok: true, head: r.head, preservedHead: r.preservedHead });
        }
        if (url.pathname === '/api/versioning/revert' && req.method === 'POST') {
          const body = JSON.parse(await readBody(req)) as { hash?: string; scope?: string };
          const scope: VersionScope = body.scope === 'system' ? 'system' : 'private';
          let r: { ok: boolean; head?: string; error?: string };
          if (scope === 'system') {
            if (!system) return json(503, { ok: false, error: 'editable system layer unavailable' });
            try { r = { ok: true, ...(await system.revertProductCommit(body.hash ?? '')) }; }
            catch (err) { r = { ok: false, error: err instanceof Error ? err.message : 'revert refused' }; }
          } else r = await revertCommit(dataDir, body.hash ?? '', scope);
          if (!r.ok) return json(400, { ok: false, error: r.error });
          await host.scan().catch(() => undefined);
          return json(200, { ok: true, head: r.head });
        }
        if (url.pathname === '/api/versioning/file' && req.method === 'GET') {
          const rel = url.searchParams.get('path') ?? '';
          const scopeParam = url.searchParams.get('scope');
          const scope: VersionScope | undefined = scopeParam === 'system' || scopeParam === 'private' ? scopeParam : undefined;
          return json(200, { ok: true, entries: await readFileHistory(dataDir, rel, 50, scope) });
        }
        if (url.pathname.startsWith('/api/versioning/commit/') && req.method === 'GET') {
          const scope: VersionScope = url.searchParams.get('scope') === 'system' ? 'system' : 'private';
          const detail = await readCommit(dataDir, url.pathname.slice('/api/versioning/commit/'.length), scope);
          return detail ? json(200, { ok: true, commit: detail }) : json(404, { ok: false, error: 'commit not found' });
        }
        // Spaces (Phase 3 Step 1): folders in the private layer, CRUD over
        // the same auth as everything else. Writes version via noteChange.
        // The Dashboard layout (Makeover Step 2): the homepage's own
        // record — read (seeding the starter layout on first read of
        // a habitat that has none) and validated write. There is no
        // DELETE here, by design.
        if (url.pathname === '/api/dashboard/layout' && req.method === 'GET') {
          try {
            const infos = host.listModules();
            const registry = tileRegistry(infos);
            return json(200, {
              ok: true,
              layout: readLayout(dataDir),
              registry: [...registry.entries()].map(([type, d]) => ({
                type, title: d.title, description: d.description, icon: d.icon, spans: d.spans,
                multiple: d.multiple, config: d.config, companion: d.companion,
                app: d.companion ? type.slice(0, type.indexOf(':')) : null,
              })),
            });
          } catch (err) { return json(500, { ok: false, error: err instanceof Error ? err.message : 'layout read failed' }); }
        }
        if (url.pathname === '/api/dashboard/layout/restore-starter' && req.method === 'POST') {
          try {
            const infos = host.listModules();
            const saved = writeLayout(dataDir, structuredClone(starterLayout(dataDir)), tileRegistry(infos), applicationRegistry(infos));
            return json(200, { ok: true, layout: saved });
          } catch (err) { return json(400, { ok: false, error: err instanceof Error ? err.message : 'restore failed' }); }
        }
        if (url.pathname === '/api/dashboard/layout' && req.method === 'PUT') {
          const body = JSON.parse(await readBody(req)) as { layout?: unknown };
          try {
            const infos = host.listModules();
            const saved = writeLayout(dataDir, body.layout as never, tileRegistry(infos), applicationRegistry(infos));
            return json(200, { ok: true, layout: saved });
          } catch (err) { return json(400, { ok: false, error: err instanceof Error ? err.message : 'layout write failed' }); }
        }
        if (url.pathname === '/api/spaces' && req.method === 'GET') {
          return json(200, { ok: true, spaces: SPACES.list() });
        }
        if (url.pathname === '/api/spaces' && req.method === 'POST') {
          const body = JSON.parse(await readBody(req)) as { id?: string; title?: string; icon?: string; color?: string; instructions?: string };
          if (!body.id || !SPACE_ID_RE.test(body.id)) return json(400, { ok: false, error: 'id required ([a-z0-9-_], starts alphanumeric)' });
          try { return json(200, { ok: true, space: SPACES.create(body.id, body.title ?? body.id, { icon: body.icon, color: body.color, instructions: body.instructions }) }); }
          catch (err) { return json(400, { ok: false, error: err instanceof Error ? err.message : 'create failed' }); }
        }
        // Space import (Fidelity Step 7 — the Share pair to the ZIP
        // export): the raw ZIP body lands as a new space. Entry names
        // are confined per-entry (no `..`, no absolutes), the archive
        // must hold exactly one top folder containing space.yaml, and
        // an id collision suffixes rather than overwriting.
        if (url.pathname === '/api/spaces/import' && req.method === 'POST') {
          const raw = await readRawBody(req);
          const buf = (req.headers['content-type'] ?? '').includes('json')
            ? Buffer.from((JSON.parse(raw.toString('utf8')) as { zipBase64?: string }).zipBase64 ?? '', 'base64')
            : raw;
          if (buf.length > 25_000_000) return json(400, { ok: false, error: 'archive is over the 25 MB import limit' });
          let entries: ReturnType<typeof readZip>;
          try { entries = readZip(buf); } catch (err) { return json(400, { ok: false, error: err instanceof Error ? err.message : 'not a zip archive' }); }
          const tops = new Set(entries.map((e) => e.name.split('/')[0]));
          if (tops.size !== 1) return json(400, { ok: false, error: 'the archive must contain exactly one space folder' });
          const top = [...tops][0];
          const yamlEntry = entries.find((e) => e.name === `${top}/space.yaml`);
          if (!yamlEntry) return json(400, { ok: false, error: 'no space.yaml in the archive — not a space export' });
          // Import understands legacy and current schemas and refuses a
          // future schema before any file is written (never silently
          // downgrade or overwrite an unknown Space record).
          const schema = validateSpaceYamlSchema(yamlEntry.data.toString('utf8'));
          if (schema.error) return json(400, { ok: false, error: schema.error });
          let total = 0;
          for (const e of entries) {
            total += e.data.length;
            if (total > 50_000_000) return json(400, { ok: false, error: 'the archive expands past 50 MB' });
            if (e.name.split('/').some((s) => s === '..' || s === '')) return json(400, { ok: false, error: `unsafe entry name: ${e.name}` });
          }
          let id = top.toLowerCase().replace(/[^a-z0-9-_]+/g, '-').replace(/^-+/, '');
          if (!SPACE_ID_RE.test(id)) return json(400, { ok: false, error: 'the folder name cannot become a space id' });
          let candidate = id;
          for (let n = 2; SPACES.read(candidate) && n < 100; n++) candidate = `${id}-${n}`;
          id = candidate;
          const destRoot = path.join(dataDir, 'spaces', id);
          for (const e of entries) {
            const rel = e.name.slice(top.length + 1);
            if (!rel) continue;
            const dest = path.join(destRoot, rel);
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            fs.writeFileSync(dest, e.data);
          }
          noteChange(dataDir, `spaces/${id}`, 'spaces: import');
          const space = SPACES.read(id);
          return space ? json(200, { ok: true, space }) : json(500, { ok: false, error: 'import wrote files but the space does not read back' });
        }
        const spaceMatch = url.pathname.match(/^\/api\/spaces\/([a-z0-9][a-z0-9-_]*)$/);
        if (spaceMatch && req.method === 'GET') {
          try {
            const space = SPACES.read(spaceMatch[1]);
            return space ? json(200, { ok: true, space }) : json(404, { ok: false, error: 'space not found' });
          } catch (err) { return json(409, { ok: false, error: err instanceof Error ? err.message : 'space schema unreadable' }); }
        }
        if (spaceMatch && req.method === 'DELETE') {
          return SPACES.remove(spaceMatch[1]) ? json(200, { ok: true }) : json(404, { ok: false, error: 'space not found' });
        }
        if (spaceMatch && req.method === 'POST') {
          const body = JSON.parse(await readBody(req)) as { title?: string; instructions?: string; icon?: string; color?: string };
          try {
            let space = null;
            if (typeof body.title === 'string') space = SPACES.rename(spaceMatch[1], body.title);
            if (typeof body.instructions === 'string') space = SPACES.setInstructions(spaceMatch[1], body.instructions) ?? space;
            if (typeof body.icon === 'string' || typeof body.color === 'string') space = SPACES.setMeta(spaceMatch[1], body) ?? space;
            return space ? json(200, { ok: true, space }) : json(404, { ok: false, error: 'space not found' });
          } catch (err) { return json(409, { ok: false, error: err instanceof Error ? err.message : 'space write refused' }); }
        }
        const modeMatch = url.pathname.match(/^\/api\/spaces\/([a-z0-9][a-z0-9-_]*)\/mode$/);
        if (modeMatch && req.method === 'POST') {
          const body = JSON.parse(await readBody(req)) as { mode?: unknown; focused?: unknown };
          try {
            const space = SPACES.setMode(modeMatch[1], body.mode, body.focused);
            return space ? json(200, { ok: true, space }) : json(404, { ok: false, error: 'space not found' });
          } catch (err) { return json(400, { ok: false, error: err instanceof Error ? err.message : 'mode write failed' }); }
        }
        const focusMatch = url.pathname.match(/^\/api\/spaces\/([a-z0-9][a-z0-9-_]*)\/focus$/);
        if (focusMatch && req.method === 'POST') {
          const body = JSON.parse(await readBody(req)) as { instance?: unknown };
          try {
            const space = SPACES.setFocused(focusMatch[1], body.instance ?? null);
            return space ? json(200, { ok: true, space }) : json(404, { ok: false, error: 'space not found' });
          } catch (err) { return json(400, { ok: false, error: err instanceof Error ? err.message : 'focus write failed' }); }
        }
        const surfaceMatch = url.pathname.match(/^\/api\/spaces\/([a-z0-9][a-z0-9-_]*)\/surfaces\/([a-z0-9][a-z0-9-_]*)$/);
        if (surfaceMatch && req.method === 'DELETE') {
          try {
            const space = SPACES.removeSurface(surfaceMatch[1], surfaceMatch[2]);
            return space ? json(200, { ok: true, space }) : json(404, { ok: false, error: 'surface or space not found' });
          } catch (err) { return json(400, { ok: false, error: err instanceof Error ? err.message : 'surface remove failed' }); }
        }
        const presentationMatch = url.pathname.match(/^\/api\/spaces\/([a-z0-9][a-z0-9-_]*)\/surfaces\/([a-z0-9][a-z0-9-_]*)\/presentation$/);
        if (presentationMatch && req.method === 'POST') {
          const body = JSON.parse(await readBody(req)) as Record<string, unknown>;
          try {
            const space = SPACES.setSurfacePresentation(presentationMatch[1], presentationMatch[2], body);
            return space ? json(200, { ok: true, space }) : json(404, { ok: false, error: 'space not found' });
          } catch (err) { return json(400, { ok: false, error: err instanceof Error ? err.message : 'presentation write failed' }); }
        }
        const surfacesMatch = url.pathname.match(/^\/api\/spaces\/([a-z0-9][a-z0-9-_]*)\/surfaces$/);
        if (surfacesMatch && req.method === 'POST') {
          const body = JSON.parse(await readBody(req)) as { surface?: unknown } & Record<string, unknown>;
          try {
            const space = SPACES.upsertSurface(surfacesMatch[1], body.surface ?? body);
            return space ? json(200, { ok: true, space }) : json(404, { ok: false, error: 'space not found' });
          } catch (err) { return json(400, { ok: false, error: err instanceof Error ? err.message : 'surface write failed' }); }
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
          try {
            const space = SPACES.setLayout(layoutMatch[1], body.layout ?? {});
            return space ? json(200, { ok: true, space }) : json(404, { ok: false, error: 'space not found' });
          } catch (err) { return json(400, { ok: false, error: err instanceof Error ? err.message : 'layout write failed' }); }
        }
        if (url.pathname === '/api/benches' && req.method === 'GET') {
          return json(200, { ok: true, benches: BENCHES.list() });
        }
        if (url.pathname === '/api/benches' && req.method === 'POST') {
          const body = JSON.parse(await readBody(req)) as { title?: string; icon?: unknown; color?: unknown };
          try {
            return json(200, { ok: true, bench: BENCHES.create(body.title ?? '', body.icon, body.color) });
          } catch (err) {
            return json(400, { ok: false, error: err instanceof Error ? err.message : 'bench create failed' });
          }
        }
        const benchMatch = url.pathname.match(/^\/api\/benches\/([^/]+)$/);
        if (benchMatch && req.method === 'POST') {
          // One update door: binding (the original field) plus the
          // Step 11 identity/lifecycle fields.
          const body = JSON.parse(await readBody(req)) as { moduleId?: string | null; title?: unknown; icon?: unknown; color?: unknown; archived?: unknown };
          try {
            return json(200, { ok: true, bench: BENCHES.update(benchMatch[1], body) });
          } catch (err) {
            return json(400, { ok: false, error: err instanceof Error ? err.message : 'bench update failed' });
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
        // Attachments (Fidelity Pass Step 3): the user's own files, via
        // his UI (admin hands — the consent gate governs the agent's
        // tools, not the admin's uploads). Stored under L1 `uploads/`;
        // the agent reads them with its own gated tools.
        if (url.pathname === '/api/uploads' && req.method === 'POST') {
          const body = JSON.parse(await readBody(req)) as { name?: string; contentBase64?: string };
          const rawName = typeof body.name === 'string' ? path.basename(body.name) : '';
          if (!rawName || rawName.startsWith('.')) return json(400, { ok: false, error: 'a file name is required' });
          if (typeof body.contentBase64 !== 'string' || !body.contentBase64) return json(400, { ok: false, error: 'contentBase64 required' });
          const data = Buffer.from(body.contentBase64, 'base64');
          if (data.length === 0) return json(400, { ok: false, error: 'empty file' });
          if (data.length > 5_000_000) return json(400, { ok: false, error: 'file too large (5 MB cap)' });
          const dir = path.join(dataDir, 'uploads');
          fs.mkdirSync(dir, { recursive: true });
          const stored = `${Date.now().toString(36)}-${rawName.replace(/[^\w.\-]+/g, '_')}`;
          fs.writeFileSync(path.join(dir, stored), data);
          return json(200, { ok: true, attachment: { name: rawName, path: `uploads/${stored}`, size: data.length } });
        }
        if (url.pathname === '/api/chat' && req.method === 'POST') {
          const body = JSON.parse(await readBody(req)) as { sessionId?: string; message?: string; spaceId?: string; benchId?: string; attachments?: { name?: string; path?: string }[]; command?: string };
          if (typeof body.message !== 'string' || body.message.length === 0) return json(400, { ok: false, error: 'message required' });
          // Slash command (0.101.0): a chat request may name a turn-kind
          // command (only /nudge today) — the engine records the command row
          // and maps it to a system instruction on the wire. Anything else
          // is refused, never quietly treated as a typed message.
          let commandName: string | undefined;
          if (body.command !== undefined) {
            const spec = commandForChat(body.command);
            if (!spec) return json(400, { ok: false, error: `not a turn command: ${String(body.command).slice(0, 40)}` });
            commandName = spec.name;
          }
          // Attachment refs are honored only for real files under L1 uploads/.
          const attachments: { name: string; path: string; size: number }[] = [];
          if (Array.isArray(body.attachments)) {
            const upRoot = path.resolve(dataDir, 'uploads');
            for (const a of body.attachments.slice(0, 8)) {
              if (typeof a?.path !== 'string' || typeof a?.name !== 'string') continue;
              const full = path.resolve(dataDir, a.path);
              if (!full.startsWith(upRoot + path.sep) || !fs.existsSync(full)) continue;
              attachments.push({ name: a.name, path: a.path, size: fs.statSync(full).size });
            }
          }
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
          // Per-session turn lock (0.92.0): a second concurrent turn on the
          // same session is refused at once with a turn-end error — no queue
          // — and the first turn is untouched. Released in finally.
          const lockKey = typeof sessionId === 'string' && sessionId.length > 0 ? sessionId : null;
          if (lockKey && ACTIVE_TURNS.has(lockKey)) {
            const busyTurnId = `busy-${Date.now().toString(36)}`;
            emit({ type: 'turn-end', turnId: busyTurnId, ts: Date.now(), outcome: 'error', error: BUSY_TURN_ERROR });
            try { res.write(`data: ${JSON.stringify({ type: 'result', turnId: busyTurnId, sessionId, outcome: 'error', reply: '' })}\n\n`); } catch { /* client gone */ }
            return res.end();
          }
          if (lockKey) ACTIVE_TURNS.set(lockKey, Date.now().toString(36));
          try {
            const result = await runTurn(
            { cfg: { ...cfg, ...readDedicatedVisionConfig(dataDir) }, dataDir, system: system ?? undefined, gate: GATE, shellIntent: pushShellIntent, spaceInstructions: (id) => SPACES.instructionsFor(id), spacesRoster: () => SPACES.list().map((s) => ({ id: s.id, title: s.title, icon: s.icon, widgetCount: s.widgetCount })), spaceWidgets: (id) => { const sp = SPACES.read(id); return sp ? sp.widgets.map((w) => ({ id: w.id, kind: w.kind, title: (typeof w.meta.name === 'string' && w.meta.name) || (typeof w.meta.title === 'string' && w.meta.title) || w.id })) : []; }, homeSketch: () => homeSketch(dataDir), memoryFiles: () => MEMORY.allContent(), identityFiles: () => IDENTITY.all('prompt'), skillCatalog: () => SKILLS.catalog(), benchPriming: (id) => BENCHES.priming(id), doxChain: (s) => buildDoxContext({ dataDir, spaceId: s.spaceId, benchId: s.benchId }) },
            { sessionId, userText: body.message, signal: ctl.signal, emit, spaceId: body.spaceId, benchId: body.benchId, attachments, ...(commandName ? { command: commandName } : {}) },
          );
          if (bench && result.sessionId) BENCHES.setSession(bench.id, result.sessionId);
          try { res.write(`data: ${JSON.stringify({ type: 'result', ...result })}\n\n`); } catch { /* client gone */ }
          return res.end();
          } finally {
            if (lockKey) ACTIVE_TURNS.delete(lockKey);
          }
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
  const main = async (): Promise<void> => {
    const caRoot = process.env.CA_L0_DIR || '/opt/ca';
    const releaseRoot = process.env.CA_RELEASE_DIR || undefined;
    setL0Root(caRoot);
    const recovery = process.env.CA_RECOVERY === '1';
    const imageRoot = process.env.CA_MODULES_DIR;
    const system = new SystemLayer({ dataDir: DATA_DIR, ...(releaseRoot ? { releaseRoot } : {}), recovery });
    const validatorPrivate = path.join(DATA_DIR, '.system-state', 'validator-private');
    fs.mkdirSync(validatorPrivate, { recursive: true });
    system.setValidator(async (candidateRoot: string) => {
      const candidate = new ModuleHost({
        ...(imageRoot ? { imageRoot } : {}),
        productRoot: path.join(candidateRoot, 'modules'),
        writableRoot: validatorPrivate,
        dataDir: DATA_DIR,
        cacheDir: path.join(DATA_DIR, '.module-cache'),
      });
      await candidate.validateAll();
    });
    const boot = await system.bootstrap();
    if (boot.available) {
      const settled = await system.prepareBoot();
      console.log(`system layer: ${settled.state}${settled.action ? ` (${settled.action})` : ''}${settled.message ? ` — ${settled.message}` : ''}`);
    } else {
      console.log(`product not installed: ${boot.message ?? 'import a release bundle from the host'}`);
    }
    const cfg = loadConfig(DATA_DIR);
    void ensureRepo(DATA_DIR);
    if (boot.available) {
      try { seedSkills(DATA_DIR, kitRoot(DATA_DIR)); } catch (e) { console.error('skill seed failed:', e); }
      try { seedIdentity(DATA_DIR); } catch (e) { console.error('identity seed failed:', e); }
      try { ensureStarterSpace(DATA_DIR); } catch (e) { console.error('starter space seed failed:', e); }
    }
    const server = createServer(DATA_DIR, { system });
    server.listen(cfg.port, '0.0.0.0', () => {
      console.log(`ca2 backend listening on ${cfg.port} (${versionMarker()}), l2=${DATA_DIR}${recovery ? ' RECOVERY' : ''}`);
    });
  };
  void main().catch((e) => { console.error('ca2 startup failed:', e); process.exitCode = 1; });
}

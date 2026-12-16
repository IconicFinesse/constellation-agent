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
import { listSessions, loadSession } from './sessions';
import { GateBroker } from './gate';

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
  return http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    const json = (code: number, obj: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(code, { 'Content-Type': 'application/json', ...headers });
      res.end(JSON.stringify(obj));
    };
    try {
      if (url.pathname === '/health') {
        return json(200, { ok: true, service: 'constellation-agent-2', phase: 2, step: 6, image: versionMarker(), authConfigured: isConfigured(l1Dir) });
      }
      if (url.pathname === '/' && req.method === 'GET') {
        // The window (Phase 2) is the front door. The Phase 1 harness stays
        // reachable at /harness until Settings (Phase 2 Step 5) absorbs its
        // functions, so no capability ever has a gap between steps.
        const index = path.join(WINDOW_DIR, 'index.html');
        if (fs.existsSync(index)) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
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
        res.writeHead(200, { 'Content-Type': MIME[path.extname(name)] ?? 'application/octet-stream' });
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
        if (url.pathname === '/api/me') return json(200, { ok: true, service: 'constellation-agent-2', phase: 2, step: 6, model: cfg.model });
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
        if (url.pathname === '/api/chat' && req.method === 'POST') {
          const body = JSON.parse(await readBody(req)) as { sessionId?: string; message?: string };
          if (typeof body.message !== 'string' || body.message.length === 0) return json(400, { ok: false, error: 'message required' });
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
            { cfg, l1Dir, l2Dir, gate: GATE },
            { sessionId: body.sessionId, userText: body.message, signal: ctl.signal, emit },
          );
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
}

if (require.main === module) {
  const cfg = loadConfig(L1_DIR);
  const server = createServer(L1_DIR);
  server.listen(cfg.port, '0.0.0.0', () => {
    console.log(`ca2 backend listening on ${cfg.port} (${versionMarker()}), l1=${L1_DIR} l2=${L2_DIR}`);
  });
}

// Constellation Agent 2.0 — Phase 0 placeholder service.
// Health endpoint + sign-in shell ONLY. No agent, no auth system, no provider keys.
// The real backend replaces this in Phase 1; Phase 0 proves the habitat around it.
'use strict';
const http = require('http');
const fs = require('fs');

const PORT = process.env.PORT || 3220;
let version = 'unknown';
try { version = fs.readFileSync('/opt/ca/VERSION', 'utf8').trim(); } catch (e) { /* marker absent */ }

const SHELL = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<title>Constellation Agent 2.0</title></head>
<body>
<h1>Constellation Agent 2.0</h1>
<p>Phase 0 habitat placeholder. The agent does not live here yet.</p>
<form method="post" action="/signin" onsubmit="return false">
<label>Admin <input type="text" name="admin" autocomplete="username"></label>
<button type="submit" disabled>Sign in (Phase 1)</button>
</form>
</body></html>`;

const server = http.createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, service: 'constellation-agent-2', phase: 0, image: version }));
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(SHELL);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`ca2 placeholder listening on ${PORT} (${version})`);
});

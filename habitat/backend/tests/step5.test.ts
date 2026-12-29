import { test } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as http from 'http';
import { toolByName } from '../src/tools';
import { ToolResult } from '../src/tools';

test('run_code hands the task to the runner and lands declared outputs in the workspace', async () => {
  const l2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-l2-'));
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const task = JSON.parse(body) as { taskId: string; code: string; outputs: string[] };
      assert.ok(task.code.includes('hello'));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        exitCode: 0, stdout: 'ran fine\n', stderr: '',
        outputs: { 'result.txt': 'the answer' },
      }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  try {
    const runCode = toolByName('run_code')!;
    const raw = await runCode.execute(
      { language: 'node', code: "console.log('hello')", outputs: ['result.txt'] },
      { dataDir: l2, runnerUrl: `http://127.0.0.1:${port}` },
    );
    const result = raw as ToolResult;
    assert.equal(result.sandboxExitCode, 0);
    assert.ok(result.sandboxTaskId?.startsWith('sbx-'));
    assert.ok(result.text.includes('ran fine'));
    const saved = path.join(l2, 'workspaces', result.sandboxTaskId!, 'result.txt');
    assert.equal(fs.readFileSync(saved, 'utf8'), 'the answer');
  } finally {
    server.close();
  }
});

test('run_code without a runner configured says so honestly', async () => {
  const l2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-l2-'));
  const out = await toolByName('run_code')!.execute({ code: 'x' }, { dataDir: l2 });
  assert.ok(String(out).includes('unavailable'));
});

test('run_code never claims a save that did not happen (F-4)', async () => {
  const l2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-l2-'));
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        exitCode: 0, exitKnown: true, stdout: 'made a symlink\n', stderr: '',
        outputs: {},
        outputResults: [{ name: 'leak.txt', status: 'dangling-symlink' }],
      }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  try {
    const raw = await toolByName('run_code')!.execute(
      { language: 'python', code: 'import os; os.symlink("/l1/canary.txt", "/work/leak.txt")', outputs: ['leak.txt'] },
      { dataDir: l2, runnerUrl: `http://127.0.0.1:${port}` },
    );
    const result = raw as ToolResult;
    assert.ok(result.text.includes('outputs skipped: leak.txt (dangling-symlink)'), result.text);
    assert.ok(result.text.includes('no outputs were saved.'), result.text);
    assert.ok(!result.text.includes('outputs saved under'), result.text);
    assert.ok(!result.text.includes('(output folder:'), result.text);
    assert.ok(!fs.existsSync(path.join(l2, 'workspaces', result.sandboxTaskId!)));
  } finally {
    server.close();
  }
});

test('run_code retries a retryable runner failure once and surfaces real messages (F-3)', async () => {
  const l2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca2-l2-'));
  let hits = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      hits++;
      if (hits === 1) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, code: 'runner-error', message: 'docker hiccup', retryable: true }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ exitCode: 0, exitKnown: true, stdout: 'second try\n', stderr: '', outputs: {}, outputResults: [] }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  try {
    const raw = await toolByName('run_code')!.execute(
      { language: 'node', code: "console.log('x')" },
      { dataDir: l2, runnerUrl: `http://127.0.0.1:${port}` },
    );
    const result = raw as ToolResult;
    assert.equal(hits, 2);
    assert.ok(result.text.includes('second try'), result.text);

    // A non-retryable rejection is not retried, and its message —
    // not a bare HTTP status — is what the caller sees.
    let hits400 = 0;
    const server400 = http.createServer((req, res) => {
      req.on('data', () => {});
      req.on('end', () => {
        hits400++;
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, code: 'bad-request', message: 'invalid output name: ../x', retryable: false }));
      });
    });
    await new Promise<void>((r) => server400.listen(0, '127.0.0.1', r));
    const port400 = (server400.address() as { port: number }).port;
    try {
      const out = await toolByName('run_code')!.execute(
        { language: 'node', code: "console.log('x')", outputs: ['../x'] },
        { dataDir: l2, runnerUrl: `http://127.0.0.1:${port400}` },
      );
      assert.equal(hits400, 1);
      assert.ok(String(out).includes('invalid output name: ../x'), String(out));
    } finally {
      server400.close();
    }
  } finally {
    server.close();
  }
});

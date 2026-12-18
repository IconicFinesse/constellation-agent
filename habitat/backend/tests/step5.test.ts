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

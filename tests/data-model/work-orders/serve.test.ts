// Задача 6.2: cli.ts serve — без токена или с чужим токеном запросы
// отклоняются 401; без переменной WORK_ORDER_HTTP_TOKEN сервер не стартует
// (код 2, имя переменной); неизвестный флаг — код 2.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const cli = join(import.meta.dirname, '../../../src/data-model/work-orders/cli.ts');

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

function runCli(args: readonly string[], env: NodeJS.ProcessEnv): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], { env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c: Buffer) => (stdout += c));
    child.stderr.on('data', (c: Buffer) => (stderr += c));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

function startServer(args: readonly string[], env: NodeJS.ProcessEnv): ChildProcess {
  return spawn(process.execPath, [cli, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
}

function kill(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    child.on('close', () => resolve());
    child.kill('SIGTERM');
  });
}

/** Ждёт, пока сервер начнёт отвечать, — опросом с чужим токеном (401). */
async function waitUntilUp(port: number, token: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: '{}',
      });
      await response.text();
      return;
    } catch {
      if (Date.now() >= deadline) {
        throw new Error('сервер не поднялся за 10 с');
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

const initializeBody = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'serve-test', version: '1.0.0' },
  },
});

test('неизвестный флаг — код 2', async () => {
  const result = await runCli(['serve', '--port', '9999'], process.env);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /--port/);
});

test('сетевой транспорт без переменной токена — код 2 с именем переменной', async () => {
  const env = { ...process.env } as Record<string, string | undefined>;
  delete env.WORK_ORDER_HTTP_TOKEN;
  const result = await runCli(['serve', '--http', '127.0.0.1:18799'], env);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /WORK_ORDER_HTTP_TOKEN/);
});

test('сетевой транспорт: чужой токен и без токена — 401, свой — 200', async () => {
  const port = 18800 + Math.floor(Math.random() * 100);
  const token = 'probe-token-42';
  const env = { ...process.env, WORK_ORDER_HTTP_TOKEN: token };
  const child = startServer(['serve', '--http', `127.0.0.1:${port}`], env);
  try {
    await waitUntilUp(port, token);

    const noToken = await fetch(`http://127.0.0.1:${port}/`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: initializeBody,
    });
    assert.equal(noToken.status, 401);
    await noToken.text();

    const wrongToken = await fetch(`http://127.0.0.1:${port}/`, {
      method: 'POST',
      headers: { authorization: 'Bearer nope', 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: initializeBody,
    });
    assert.equal(wrongToken.status, 401);
    await wrongToken.text();

    const proper = await fetch(`http://127.0.0.1:${port}/`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: initializeBody,
    });
    assert.equal(proper.status, 200);
    const payload = (await proper.json()) as { result?: { serverInfo?: { name?: string } } };
    assert.equal(payload.result?.serverInfo?.name, 'forge-work-order');
  } finally {
    await kill(child);
  }
});

test('stdio: сервер стартует и живёт до сигнала', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'forge-serve-stdio-'));
  const child = startServer(['serve', '--work-orders-dir', dir], process.env);
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(child.exitCode, null, 'сервер работает');
  await kill(child);
});

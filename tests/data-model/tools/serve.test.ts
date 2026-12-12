// Задача 3.2: cli.ts serve — без переменной FORGE_MCP_HTTP_TOKEN сетевой
// транспорт не стартует (код 2 с именем переменной); чужой токен и запрос
// без токена — 401; не POST — 405; инициализация — 200 с именем forge-tools;
// неизвестный флаг — код 2.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';

const cli = join(import.meta.dirname, '../../../src/data-model/tools/cli.ts');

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
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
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

test('вызов без подкоманды — код 2', async () => {
  const result = await runCli([], process.env);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /вызов:/);
});

test('сетевой транспорт без переменной токена — код 2 с именем переменной', async () => {
  const env = { ...process.env } as Record<string, string | undefined>;
  delete env.FORGE_MCP_HTTP_TOKEN;
  const result = await runCli(['serve', '--http', '127.0.0.1:18899'], env);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /FORGE_MCP_HTTP_TOKEN/);
});

test('сетевой транспорт: чужой токен — 401, не POST — 405, инициализация — 200 forge-tools', async () => {
  const port = 18900 + Math.floor(Math.random() * 100);
  const token = 'probe-tools-token';
  const env = { ...process.env, FORGE_MCP_HTTP_TOKEN: token };
  const child = startServer(['serve', '--http', `127.0.0.1:${port}`], env);
  try {
    await waitUntilUp(port, token);

    const wrongToken = await fetch(`http://127.0.0.1:${port}/`, {
      method: 'POST',
      headers: { authorization: 'Bearer nope', 'content-type': 'application/json' },
      body: initializeBody,
    });
    assert.equal(wrongToken.status, 401);
    await wrongToken.text();

    const notPost = await fetch(`http://127.0.0.1:${port}/`, {
      method: 'GET',
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(notPost.status, 405);
    await notPost.text();

    const proper = await fetch(`http://127.0.0.1:${port}/`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: initializeBody,
    });
    assert.equal(proper.status, 200);
    const payload = (await proper.json()) as { result?: { serverInfo?: { name?: string } } };
    assert.equal(payload.result?.serverInfo?.name, 'forge-tools');
  } finally {
    await kill(child);
  }
});

test('stdio: сервер стартует и живёт до сигнала', async () => {
  const child = startServer(['serve'], process.env);
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(child.exitCode, null, 'сервер работает');
  await kill(child);
});

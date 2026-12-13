// Задача 3.3: мост call без служб — model_check учебного проекта даёт код 0
// и вывод команды; model_add_entity с именем вне правила — код 1; неизвестный
// инструмент и аргументы не JSON — код 3; вызов с --http доходит до сервера
// из задачи 3.2.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';

const cli = join(import.meta.dirname, '../../../src/data-model/tools/cli.ts');

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

function runCli(args: readonly string[], env: NodeJS.ProcessEnv = process.env): Promise<RunResult> {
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

/** Путь учебного проекта относительно корня forge — мост передаёт его серверу. */
const supportProject = 'tests/support/project';

test('model_check учебного проекта: код 0 и вывод команды', async () => {
  const result = await runCli(['call', 'model_check', JSON.stringify({ project: supportProject })]);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /нарушений нет|черновик/i);
});

test('model_add_entity с именем вне правила: код 1 Инструмента', async () => {
  const result = await runCli([
    'call',
    'model_add_entity',
    JSON.stringify({ project: '.tmp/tools-call-bad-entity', entity: 'заказ' }),
  ]);
  assert.equal(result.code, 1, `stderr: ${result.stderr}`);
  assert.match(result.stderr, /./);
});

test('неизвестный инструмент: код 3 с причиной', async () => {
  const result = await runCli(['call', 'model_explode', '{}']);
  assert.equal(result.code, 3);
  assert.match(result.stderr, /model_explode|неизвестен/);
});

test('аргументы не JSON: код 2 — вызов самого моста', async () => {
  const result = await runCli(['call', 'model_check', '{не json}']);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /JSON/);
});

test('инструмент чтения: код 0 и JSON-перечень файлов', async () => {
  const result = await runCli(['call', 'read_draft', JSON.stringify({ project: supportProject })]);
  assert.equal(result.code, 0, result.stderr);
  const payload = JSON.parse(result.stdout) as { files: { path: string }[] };
  assert.equal(payload.files.some((file) => file.path === 'buf.yaml'), true);
});

test('read_apply_data_kit: код 0 и документ комплекта в stdout', async () => {
  const result = await runCli(['call', 'read_apply_data_kit', JSON.stringify({ project: supportProject })]);
  assert.equal(result.code, 0, result.stderr);
  // Командный инструмент: мост печатает stdout команды как есть — документ комплекта.
  const document = JSON.parse(result.stdout) as { files: { path: string; content?: string; contentBase64?: string }[] };
  assert.equal(document.files.some((file) => file.path === 'manifest.json'), true, 'документ комплекта');
  const jar = document.files.find((file) => file.path.startsWith('liquibase_libs/'));
  assert.ok(jar !== undefined && typeof jar.contentBase64 === 'string' && jar.contentBase64.length > 1_000_000);
});

test('вызов с --http доходит до работающего сервера', async () => {
  const port = 19100 + Math.floor(Math.random() * 100);
  const token = 'call-bridge-token';
  const env = { ...process.env, FORGE_MCP_HTTP_TOKEN: token };
  const server = spawn(process.execPath, [cli, 'serve', '--http', `127.0.0.1:${port}`], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    const deadline = Date.now() + 10_000;
    for (;;) {
      try {
        const probe = await fetch(`http://127.0.0.1:${port}/`, {
          method: 'POST',
          headers: { authorization: `Bearer nope`, 'content-type': 'application/json' },
          body: '{}',
        });
        await probe.text();
        break;
      } catch {
        if (Date.now() >= deadline) {
          throw new Error('сервер не поднялся за 10 с');
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }

    const result = await runCli(
      [
        'call',
        'read_apply_data',
        JSON.stringify({ project: supportProject }),
        '--http',
        `127.0.0.1:${port}`,
      ],
      env,
    );
    assert.equal(result.code, 0, result.stderr);
    const payload = JSON.parse(result.stdout) as { files: { path: string }[] };
    assert.equal(
      payload.files.some((file) => file.path.startsWith('apply-data/changelogs/')),
      true,
      'Данные наката учебного проекта прочитаны',
    );
  } finally {
    await new Promise<void>((resolve) => {
      server.on('close', () => resolve());
      server.kill('SIGTERM');
    });
  }
});

test('вызов с --http без переменной токена — ошибка вызова', async () => {
  const env = { ...process.env } as Record<string, string | undefined>;
  delete env.FORGE_MCP_HTTP_TOKEN;
  const result = await runCli(['call', 'model_check', '{}', '--http', '127.0.0.1:19999'], env);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /FORGE_MCP_HTTP_TOKEN/);
});

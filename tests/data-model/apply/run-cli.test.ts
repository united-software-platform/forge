// Задача 4.1: CLI Наката в Проверочную базу данных — разбор аргументов
// и ошибки вызова без служб: флаги Наката без подкоманды, секрет в аргументе,
// координаты вне правила, незаданный секрет, неизвестный флаг, Накат без
// Данных наката. Прежние вызовы — cli.test.ts и export-cli.test.ts.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const cli = join(import.meta.dirname, '../../../src/data-model/apply/cli.ts');

interface RunResult {
  code: number;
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
    child.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }));
  });
}

/** Окружение с заданными секретами; лишние переменные убраны. */
const withSecrets: NodeJS.ProcessEnv = {
  PATH: process.env.PATH,
  POSTGRES_PASSWORD: 'pg',
  OPENSEARCH_ADMIN_PASSWORD: 'os',
};

test('флаги Наката без подкоманды: код 2, stderr называет допустимые подкоманды', async () => {
  const result = await runCli(['--database', 'forge_verification'], withSecrets);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /подкоманда не задана/);
  assert.match(result.stderr, /ping, prepare, apply, clean/);
});

test('секрет в аргументе --password: код 2 до разбора остальных', async () => {
  const result = await runCli(['ping', '--password', 'x'], withSecrets);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /переменной окружения/);
});

test('имя базы вне правила: код 2 до служб', async () => {
  const result = await runCli(['ping', '--database', 'orders'], withSecrets);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /имя базы данных — forge_verification/);
  assert.match(result.stderr, /orders/);
});

test('префикс индексов вне правила: код 2 до служб', async () => {
  const result = await runCli(['ping', '--index-prefix', 'orders_'], withSecrets);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /префикс индексов — forge_verification_/);
});

test('незаданный секрет: код 2, stderr называет переменную', async () => {
  const env = { ...withSecrets } as Record<string, string | undefined>;
  delete env.OPENSEARCH_ADMIN_PASSWORD;
  const result = await runCli(['ping'], env);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /OPENSEARCH_ADMIN_PASSWORD/);
});

test('неизвестный флаг: код 2', async () => {
  const result = await runCli(['ping', '--wat'], withSecrets);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /--wat/);
});

test('Накат без подготовленной базы и без Данных наката: код 2, названо отсутствующее', async () => {
  const empty = await mkdtemp(join(tmpdir(), 'forge-run-cli-'));
  const result = await runCli([empty, 'apply'], withSecrets);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /Нет данных наката/);
  assert.match(result.stderr, /model-apply-data/);
});

test('неизвестная подкоманда: код 2 с перечнем допустимых', async () => {
  const result = await runCli(['.', 'import'], withSecrets);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /import/);
  assert.match(result.stderr, /ping, prepare, apply, clean, export/);
});

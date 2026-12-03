// Задача 4.6: команда без служб — цель не задана, --password, секрет не задан,
// нарушения черновика со строкой в stderr, недоступная база данных.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';

const cli = join(import.meta.dirname, '../../src/db-model-verification/cli.ts');
const casesDir = join(import.meta.dirname, '../apply-data-output/cases');
const projectDir = join(import.meta.dirname, '../apply-data-output/project');

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

function runCli(
  args: string[],
  env: NodeJS.ProcessEnv = { ...process.env, POSTGRES_PASSWORD: 'dummy' },
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], { env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }));
  });
}

test('цель не задана — код 2', async () => {
  const result = await runCli([projectDir]);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /цель не задана или неизвестна/);
  assert.equal(result.stdout, '');
});

test('цель вне словаря — код 2', async () => {
  const result = await runCli([projectDir, '--target', 'mysql']);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /mysql/);
});

test('аргумент --password отвергается — код 2', async () => {
  const result = await runCli([projectDir, '--target', 'postgresql', '--database', 'x', '--password', 'nope']);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /пароль передаётся только переменной окружения/);
  assert.equal(result.stdout, '');
});

test('секрет не задан — код 2, без подключения', async () => {
  const result = await runCli(
    [projectDir, '--target', 'postgresql', '--database', 'x'],
    { ...process.env, POSTGRES_PASSWORD: '' },
  );
  assert.equal(result.code, 2);
  assert.match(result.stderr, /POSTGRES_PASSWORD не задана/);
});

test('база данных не задана для postgresql — код 2', async () => {
  const result = await runCli([projectDir, '--target', 'postgresql']);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /--database/);
});

test('нарушения черновика: код 2 и файл со строкой в stderr', async () => {
  for (const caseName of ['entity-without-id', 'unknown-reference', 'type-out-of-dictionary']) {
    const result = await runCli([
      join(casesDir, caseName),
      '--target', 'postgresql',
      '--database', 'x',
    ]);
    assert.equal(result.code, 2, caseName);
    assert.match(result.stderr, /case\/model\.proto:\d+: /, `${caseName}: файл и строка`);
    assert.equal(result.stdout, '', `${caseName}: отчёт не выводился`);
  }
});

test('недоступная база данных — код 2, stdout пуст', async () => {
  const result = await runCli([
    projectDir,
    '--target', 'postgresql',
    '--database', 'x',
    '--port', '1',
  ]);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /не удалось прочитать схему БД цели postgresql/);
  assert.equal(result.stdout, '');
});

test('неизвестный аргумент — код 2', async () => {
  const result = await runCli([projectDir, '--target', 'postgresql', '--database', 'x', '--verbose']);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /аргументы команды не разобраны/);
});

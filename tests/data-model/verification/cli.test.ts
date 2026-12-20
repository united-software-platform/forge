// Задача 4.6: команда без служб — цель не задана, --password, секрет не задан,
// нарушения черновика со строкой в stderr, недоступная база данных.
// Задача 5.4: подкоманда check-apply-data — те же правила аргументов Наката.
// Задача 2.1: оставшийся forge.yaml не читается — на код возврата не влияет,
// отказ приходит от подключения, не от конфигурации.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const cli = join(import.meta.dirname, '../../../src/data-model/verification/cli.ts');
const casesDir = join(import.meta.dirname, '../apply/cases');
const projectDir = join(import.meta.dirname, '../../support/project');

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

test('check-apply-data с --password — код 2, к службам обращения нет', async () => {
  const result = await runCli([projectDir, 'check-apply-data', '--password', 'nope']);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /пароль передаётся только переменной окружения/);
});

test('check-apply-data с именем вне правила — код 2 до служб', async () => {
  const result = await runCli([projectDir, 'check-apply-data', '--database', 'orders']);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /имя базы данных — forge_verification/);
  assert.match(result.stderr, /orders/);
});

test('check-apply-data с префиксом вне правила — код 2 до служб', async () => {
  const result = await runCli([projectDir, 'check-apply-data', '--index-prefix', 'orders_']);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /префикс индексов — forge_verification_/);
});

test('check-apply-data без секрета — код 2, stderr называет переменную', async () => {
  const result = await runCli([projectDir, 'check-apply-data'], { PATH: process.env.PATH });
  assert.equal(result.code, 2);
  assert.match(result.stderr, /POSTGRES_PASSWORD/);
});

test('check-apply-data без Данных наката — код 2 с подсказкой', async () => {
  const empty = await mkdtemp(join(tmpdir(), 'forge-verify-cli-'));
  const result = await runCli([empty, 'check-apply-data'], {
    PATH: process.env.PATH,
    POSTGRES_PASSWORD: 'pg',
    OPENSEARCH_ADMIN_PASSWORD: 'os',
  });
  assert.equal(result.code, 2);
  assert.match(result.stderr, /Нет данных наката/);
});

/** Копия учебного проекта с forge.yaml заданного содержимого. */
async function projectWithForgeYaml(content: string): Promise<string> {
  const project = await mkdtemp(join(tmpdir(), 'forge-verify-yaml-'));
  await cp(projectDir, project, {
    recursive: true,
    filter: (source) => !source.endsWith('/apply-data'),
  });
  await writeFile(join(project, 'forge.yaml'), content, 'utf8');
  return project;
}

/** Прогон цели opensearch без службы: отказ приходит от подключения —
 *  forge.yaml на путь до него и на код возврата не влияет. */
async function runOpensearchWithoutService(project: string, extraArgs: readonly string[] = []): Promise<RunResult> {
  return runCli(
    [project, '--target', 'opensearch', '--port', '1', ...extraArgs],
    { ...process.env, OPENSEARCH_ADMIN_PASSWORD: 'dummy' },
  );
}

test('Префикс из конфигурации: forge.yaml не читается, индексы без префикса', async () => {
  const project = await projectWithForgeYaml('targets:\n  opensearch:\n    index_prefix: forge_\n');
  try {
    const result = await runOpensearchWithoutService(project);
    assert.equal(result.code, 2);
    assert.doesNotMatch(result.stderr, /forge\.yaml/, 'файл конфигурации не назван');
    assert.match(result.stderr, /не удалось прочитать схему БД цели opensearch/);
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test('Аргумент важнее конфигурации: --index-prefix принят, файл не читается', async () => {
  const project = await projectWithForgeYaml('targets:\n  opensearch:\n    index_prefix: forge_\n');
  try {
    const result = await runOpensearchWithoutService(project, ['--index-prefix', 'check_']);
    assert.equal(result.code, 2);
    assert.doesNotMatch(result.stderr, /forge\.yaml/, 'файл конфигурации не назван');
    assert.match(result.stderr, /не удалось прочитать схему БД цели opensearch/);
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test('Конфигурация недействительна: на код возврата не влияет', async () => {
  const project = await projectWithForgeYaml('targets:\n  extraneous: {}\n');
  try {
    const result = await runOpensearchWithoutService(project);
    assert.equal(result.code, 2);
    assert.doesNotMatch(result.stderr, /forge\.yaml/, 'файл конфигурации не назван');
    assert.match(result.stderr, /не удалось прочитать схему БД цели opensearch/);
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

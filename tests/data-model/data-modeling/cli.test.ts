// Задача 4.4 и 1.3: команда — прогон cli.ts процессом. Неизвестная команда
// и неизвестный аргумент дают код 2; успех — код 0 и строку с файлом;
// отказ — код 1 и причину в stderr; без buf в PATH — код 2 (D8, D12).
// init — без аргумента пакета: идентичность из записи рабочего каталога.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const forgeRoot = resolve(import.meta.dirname, '../../..');

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

function runCli(args: readonly string[], env: NodeJS.ProcessEnv = process.env): Promise<RunResult> {
  return new Promise((resolveRun, reject) => {
    const child = spawn(process.execPath, ['src/data-model/data-modeling/cli.ts', ...args], {
      cwd: forgeRoot,
      env,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (code) => resolveRun({ code: code ?? -1, stdout, stderr }));
  });
}

async function tempProject(): Promise<string> {
  await mkdir(join(forgeRoot, '.tmp/cli'), { recursive: true });
  const dir = await mkdtemp(join(forgeRoot, '.tmp/cli', 'project-'));
  await writeFile(join(dir, '.forge-work.json'), '{"model":"orders","project":"shop","changeId":"test"}\n', 'utf8');
  return dir;
}

test.after(async () => {
  await rm(join(forgeRoot, '.tmp/cli'), { recursive: true, force: true });
});

test('неизвестная команда и неизвестный аргумент дают код 2', async () => {
  const unknownCommand = await runCli(['no-such-command']);
  assert.equal(unknownCommand.code, 2);
  assert.match(unknownCommand.stderr, /команда не задана или неизвестна/);

  const project = await tempProject();
  const unknownOption = await runCli([project, 'add-entity', '--count', '2']);
  assert.equal(unknownOption.code, 2);
  assert.match(unknownOption.stderr, /аргументы команды не разобраны/);

  const noValues = await runCli([project, 'add-enum', 'OrderStatus']);
  assert.equal(noValues.code, 2);
  assert.match(noValues.stderr, /add-enum принимает имя перечисления и хотя бы одно значение/);
});

test('успех даёт код 0 и строку с записанным файлом; отказ — код 1 и причину', async () => {
  const project = await tempProject();

  const init = await runCli([project, 'init']);
  assert.equal(init.code, 0);
  // Сценарий «Пространство имён»: файл модели — из записи shop + orders.
  assert.match(init.stdout, /proto\/shop\/orders\/v1\/orders\.proto/);

  // Сценарий «Выполнено»: код 0, stdout называет записанный файл.
  const added = await runCli([project, 'add-entity', 'Customer']);
  assert.equal(added.code, 0);
  assert.match(added.stdout, /proto\/shop\/orders\/v1\/orders\.proto/);

  // Сценарий «Отказ по аргументам»: код 1, причина в stderr.
  const refused = await runCli([project, 'add-attribute', 'Unknown', 'name:string']);
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /Сущности Unknown нет/);
});

test('check в forge: пустой модуль — сообщение и код 0', async () => {
  const result = await runCli(['check']);
  assert.equal(result.code, 0);
  assert.match(result.stdout, /Модуль proto\/ пуст — proto-файлов нет, проверять нечего\./);
});

test('без buf в PATH — код 2', async () => {
  const project = await tempProject();
  const init = await runCli([project, 'init']);
  assert.equal(init.code, 0);
  const result = await runCli([project, 'check'], { ...process.env, PATH: '/nonexistent-forge-cli' });
  assert.equal(result.code, 2);
  assert.match(result.stderr, /buf не найден/);
});

test('init с позиционным аргументом пакета — код 2; без записи — код 1', async () => {
  const project = await tempProject();

  // Аргумент пакета снят: пространство имён выводится из записи.
  const withArg = await runCli([project, 'init', 'shop.orders']);
  assert.equal(withArg.code, 2);
  assert.match(withArg.stderr, /не принимает позиционных аргументов/);

  // Сценарий «Записи нет»: без .forge-work.json — код 1 с подсказкой об open.
  await rm(join(project, '.forge-work.json'), { force: true });
  const noRecord = await runCli([project, 'init']);
  assert.equal(noRecord.code, 1);
  assert.match(noRecord.stderr, /\.forge-work\.json/);
});

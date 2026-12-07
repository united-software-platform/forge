// Задача 4.7: CLI — коды возврата 0, 1 и 2, сообщение пустого модуля.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const cli = join(import.meta.dirname, '../../../src/data-model/apply/cli.ts');

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

function runCli(projectDir: string, env: NodeJS.ProcessEnv = process.env): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, projectDir], { env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c: Buffer) => (stdout += c));
    child.stderr.on('data', (c: Buffer) => (stderr += c));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }));
  });
}

test('учебный проект: код 0, файлы записаны, повторный запуск даёт те же файлы', async () => {
  const project = join(import.meta.dirname, '../../support/project');
  const first = await runCli(project);
  assert.equal(first.code, 0, first.stderr);

  const changelogPath = join(project, 'apply-data/postgresql/changelog.yaml');
  const firstBytes = await readFile(changelogPath, 'utf8');
  const second = await runCli(project);
  assert.equal(second.code, 0, second.stderr);
  assert.equal(await readFile(changelogPath, 'utf8'), firstBytes, 'повторный вывод идентичен');
});

test('случай ошибки: код 1, нарушение с файлом и строкой', async () => {
  const result = await runCli(join(import.meta.dirname, 'cases/unknown-reference'));
  assert.equal(result.code, 1);
  assert.match(result.stderr, /case\/model\.proto:\d+: .+неизвестную Сущность/);
});

test('каталог без доступного buf: код 2', async () => {
  const result = await runCli(join(import.meta.dirname, '../../support/project'), { ...process.env, PATH: '' });
  assert.equal(result.code, 2);
  assert.match(result.stderr, /buf/);
});

test('пустой модуль: код 0 и сообщение', async () => {
  const empty = await mkdtemp(join(tmpdir(), 'forge-empty-'));
  const result = await runCli(empty);
  assert.equal(result.code, 0);
  assert.match(result.stdout, /выводить нечего/i);
  const entries = await readdir(empty).catch((): string[] => []);
  assert.equal(entries.includes('apply-data'), false, 'файлов не записано');
});

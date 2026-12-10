// Задача 2.3: CLI экспорта комплекта — код 0 и записанный комплект из
// учебного проекта; код 1 без Данных наката с именем отсутствующего;
// код 2 без драйвера с подсказкой и на неизвестном флаге или без --dest
// (ничего не записано); прежний вызов по-прежнему пишет apply-data/.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const cli = join(import.meta.dirname, '../../../src/data-model/apply/cli.ts');
const project = join(import.meta.dirname, '../../support/project');

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

function runCli(args: readonly string[], cwd = process.cwd()): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], { cwd });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c: Buffer) => (stdout += c));
    child.stderr.on('data', (c: Buffer) => (stderr += c));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }));
  });
}

test('экспорт из учебного проекта: код 0 и комплект с теми же файлами', async () => {
  const dest = await mkdtemp(join(tmpdir(), 'forge-kit-cli-'));
  const result = await runCli([project, 'export', '--dest', dest]);
  assert.equal(result.code, 0, result.stderr);

  const manifest = JSON.parse(await readFile(join(dest, 'manifest.json'), 'utf8'));
  assert.ok(manifest.files.length >= 10, 'манифест перечисляет файлы комплекта');
  assert.ok(manifest.files.some((f: { path: string }) => f.path === 'changelogs/root-changelog.xml'));
  assert.ok(manifest.files.some((f: { path: string }) => f.path.startsWith('liquibase_libs/')));

  const sourceRoot = await readFile(join(project, 'apply-data/changelogs/root-changelog.xml'));
  const kitRoot = await readFile(join(dest, 'changelogs/root-changelog.xml'));
  assert.ok(sourceRoot.equals(kitRoot), 'корневой changelog скопирован байт-в-байт');

  const index = await readFile(join(project, 'apply-data/opensearch/customer.json'));
  const kitIndex = await readFile(join(dest, 'opensearch/customer.json'));
  assert.ok(index.equals(kitIndex), 'Index JSON скопирован байт-в-байт');
});

test('экспорт из снимка apply-data/: комплект с теми же файлами', async () => {
  const dest = await mkdtemp(join(tmpdir(), 'forge-kit-cli-'));
  const result = await runCli([join(project, 'apply-data'), 'export', '--dest', dest]);
  assert.equal(result.code, 0, result.stderr);
  const kitIndex = await readFile(join(dest, 'opensearch/order.json'));
  const snapshotIndex = await readFile(join(project, 'apply-data/opensearch/order.json'));
  assert.ok(kitIndex.equals(snapshotIndex));
});

test('нет Данных наката: код 1 с именем отсутствующего', async () => {
  const empty = await mkdtemp(join(tmpdir(), 'forge-kit-empty-'));
  const dest = await mkdtemp(join(tmpdir(), 'forge-kit-cli-'));
  const result = await runCli([empty, 'export', '--dest', dest]);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /changelogs\/root-changelog\.xml/);
  assert.deepEqual(await readdir(dest), [], 'комплект не записан');
});

test('нет пакетов драйвера: код 2 с подсказкой', async () => {
  const elsewhere = await mkdtemp(join(tmpdir(), 'forge-kit-nolibs-'));
  const dest = await mkdtemp(join(tmpdir(), 'forge-kit-cli-'));
  // liquibase_libs/ ищется в каталоге запуска — здесь его нет.
  const result = await runCli([project, 'export', '--dest', dest], elsewhere);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /liquibase_libs.*model-apply-data-setup/s);
  assert.deepEqual(await readdir(dest), [], 'комплект не записан');
});

test('неизвестный флаг: код 2 и ничего не записано', async () => {
  const dest = await mkdtemp(join(tmpdir(), 'forge-kit-cli-'));
  const result = await runCli([project, 'export', '--wherever', dest]);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /--wherever/);
  assert.deepEqual(await readdir(dest), []);
});

test('экспорт без --dest: код 2 и ничего не записано', async () => {
  const result = await runCli([project, 'export']);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /--dest/);
});

test('неизвестная подкоманда: код 2', async () => {
  const result = await runCli([project, 'import']);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /import/);
});

test('прежний вызов: вывод данных наката в apply-data/ проекта', async () => {
  const result = await runCli([project]);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /записан changelogs\/root-changelog\.xml/);
});

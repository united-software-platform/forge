// Задача 2.3: CLI экспорта комплекта — код 0 и записанный комплект из
// учебного проекта; код 1 без Данных наката с именем отсутствующего;
// код 2 без драйвера с подсказкой и на неизвестном флаге или без --dest
// (ничего не записано); прежний вызов по-прежнему пишет apply-data/.
//
// Задача 1.3 изменения model-change-delivery: форма документа — export
// --stdout печатает комплект одной строкой JSON, равный комплекту в каталоге
// того же проекта; коды 1 и 2 без документа; --dest и --stdout исключают
// друг друга, --stdout без export — код 2.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { KitDocument, KitDocumentFile } from '../../../src/data-model/apply/application/contracts.ts';

const cli = join(import.meta.dirname, '../../../src/data-model/apply/cli.ts');
const project = join(import.meta.dirname, '../../support/project');

/** Файлы каталога рекурсивно — пути относительно корня. */
async function listFiles(root: string, dir = root): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listFiles(root, full)));
    } else {
      files.push(full.slice(root.length + 1));
    }
  }
  return files;
}

/** Байты файла документа: текст — UTF-8, двоичное — Base64. */
function documentBytes(file: KitDocumentFile): Buffer {
  return 'content' in file ? Buffer.from(file.content, 'utf8') : Buffer.from(file.contentBase64, 'base64');
}

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

function runCli(args: readonly string[], cwd = process.cwd()): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], { cwd });
    // Куски собираются буферами и декодируются один раз: кусок может
    // разрезать многобайтный символ UTF-8 — поразрядное приращение строк
    // дало бы замену и другие байты.
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    child.stdout.on('data', (c: Buffer) => stdoutChunks.push(c));
    child.stderr.on('data', (c: Buffer) => stderrChunks.push(c));
    child.on('error', reject);
    child.on('close', (code) =>
      resolve({
        code: code ?? -1,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
      }),
    );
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

test('экспорт документом: код 0, документ равен комплекту в каталоге того же проекта', async () => {
  // Собственная копия учебного проекта: параллельные тести регенерируют
  // его apply-data/ с текущими отметками времени — две формы экспорта
  // расходились бы на чужой записи.
  const own = await mkdtemp(join(tmpdir(), 'forge-kit-cli-own-'));
  await cp(project, own, { recursive: true });
  const dest = await mkdtemp(join(tmpdir(), 'forge-kit-cli-'));
  const toDirectory = await runCli([own, 'export', '--dest', dest]);
  const toStdout = await runCli([own, 'export', '--stdout']);
  assert.equal(toDirectory.code, 0, toDirectory.stderr);
  assert.equal(toStdout.code, 0, toStdout.stderr);
  assert.equal(toStdout.stderr, '');
  assert.equal(toStdout.stdout.endsWith('\n'), true, 'документ — одна строка с переводом');
  assert.equal(toStdout.stdout.trim().split('\n').length, 1, 'документ — одна строка JSON');

  const document = JSON.parse(toStdout.stdout) as KitDocument;
  assert.deepEqual(
    document.files.map((file) => file.path).sort(),
    (await listFiles(dest)).sort(),
  );
  for (const file of document.files) {
    const onDisk = await readFile(join(dest, file.path));
    assert.equal(file.size, onDisk.length, file.path);
    assert.equal(file.sha256, createHash('sha256').update(onDisk).digest('hex'), file.path);
    assert.ok(documentBytes(file).equals(onDisk), file.path);
  }

  // Манифест в документе перечисляет файлы комплекта с теми же суммами и размерами.
  const manifestEntry = document.files.find((file) => file.path === 'manifest.json');
  assert.ok(manifestEntry !== undefined && 'content' in manifestEntry, 'манифест — в документе');
  const manifest = JSON.parse(manifestEntry.content) as { files: { path: string; sha256: string; size: number }[] };
  for (const entry of manifest.files) {
    const file = document.files.find((candidate) => candidate.path === entry.path);
    assert.deepEqual(file === undefined ? undefined : [file.sha256, file.size], [entry.sha256, entry.size], entry.path);
  }
});

test('документ: пакет драйвера идёт contentBase64 с байтами liquibase_libs/ каталога запуска', async () => {
  const result = await runCli([project, 'export', '--stdout']);
  assert.equal(result.code, 0, result.stderr);
  const document = JSON.parse(result.stdout) as KitDocument;
  const jars = document.files.filter((file) => file.path.startsWith('liquibase_libs/'));
  assert.ok(jars.length > 0, 'в комплекте есть пакет драйвера');
  for (const jar of jars) {
    assert.ok('contentBase64' in jar, jar.path);
    const source = await readFile(join(process.cwd(), jar.path));
    assert.ok(documentBytes(jar).equals(source), jar.path);
  }
});

test('экспорт документом без Данных наката: код 1 с именем отсутствующего, документа нет', async () => {
  const empty = await mkdtemp(join(tmpdir(), 'forge-kit-empty-'));
  const result = await runCli([empty, 'export', '--stdout']);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /changelogs\/root-changelog\.xml/);
  assert.equal(result.stdout, '');
});

test('экспорт документом без пакетов драйвера: код 2 с подсказкой, документа нет', async () => {
  const elsewhere = await mkdtemp(join(tmpdir(), 'forge-kit-nolibs-'));
  const result = await runCli([project, 'export', '--stdout'], elsewhere);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /liquibase_libs.*model-apply-data-setup/s);
  assert.equal(result.stdout, '');
});

test('--dest и --stdout вместе: код 2, ничего не записано и не напечатано', async () => {
  const dest = await mkdtemp(join(tmpdir(), 'forge-kit-cli-'));
  const result = await runCli([project, 'export', '--dest', dest, '--stdout']);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /--dest.*--stdout/s);
  assert.equal(result.stdout, '');
  assert.deepEqual(await readdir(dest), []);
});

test('--stdout без export: код 2', async () => {
  const result = await runCli([project, '--stdout']);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /--stdout/);
});

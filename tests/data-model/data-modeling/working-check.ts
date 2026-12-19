// Доказательство «рабочая» Инструмента формирования (D11): модель учебного
// проекта решения о Выводе данных наката строится командами через CLI
// в двух каталогах, check даёт 0; данные наката построенной модели совпадают
// с эталоном с точностью до отметки времени (Index JSON — байт в байт);
// повторное построение даёт те же proto-файлы; цепочка до схемы — накат
// в пустые PostgreSQL и OpenSearch и Сверка 3 по обеим целям с кодом 0;
// созданное убирается. Недоступная служба — ошибка с именем службы, без пропусков.

import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import pg from 'pg';
import {
  applyTrainingProject,
  expectEqualUpToTimestamps,
  requireSecrets,
} from '../../support/apply-training-project.ts';

const forgeRoot = resolve(import.meta.dirname, '../../..');
const expectedDir = join(forgeRoot, 'tests/support/project/expected');
const DATABASE_NAME = 'forge_form_check_pg';
const INDEX_PREFIX = 'forge_form_check_';
const RECORD_PROJECT = 'forge';
const RECORD_MODEL = 'example';
// Пространство имён записи: пакет forge.example.v1,
// файл proto/forge/example/v1/example.proto.

// Служба OpenSearch отвечает по HTTPS с самоподписанным сертификатом:
// проверка локальная, валидацию сертификата в её процессе отключаем.
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Запускает Инструмент формирования в каталоге проекта. */
function runForm(project: string, args: readonly string[]): Promise<RunResult> {
  return new Promise((resolveRun, reject) => {
    const child = spawn(
      process.execPath,
      ['src/data-model/data-modeling/cli.ts', project, ...args],
      { cwd: forgeRoot },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (code) => resolveRun({ code: code ?? -1, stdout, stderr }));
  });
}

function runTool(script: string, args: readonly string[]): Promise<RunResult> {
  return new Promise((resolveRun, reject) => {
    const child = spawn(process.execPath, [script, ...args], { cwd: forgeRoot });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (code) => resolveRun({ code: code ?? -1, stdout, stderr }));
  });
}

/** Последовательность команд, воспроизводящая модель учебного проекта. */
const COMMANDS: readonly (readonly string[])[] = [
  ['init'],
  ['add-enum', 'OrderStatus', 'NEW', 'PAID'],
  ['add-entity', 'Customer'],
  ['add-entity', 'Order'],
  ['add-attribute', 'Customer', 'name:string'],
  ['add-attribute', 'Customer', 'birth_date:Date'],
  ['add-attribute', 'Customer', 'note:string', '--optional'],
  ['add-attribute', 'Order', 'customer_id:Customer'],
  ['add-attribute', 'Order', 'status:OrderStatus'],
  ['add-attribute', 'Order', 'note:string', '--optional'],
  ['add-attribute', 'Order', 'created_at:Timestamp'],
];

/** Запись рабочего каталога — идентичность модуля для init. */
async function writeRecord(project: string): Promise<void> {
  const { writeFile } = await import('node:fs/promises');
  await writeFile(
    join(project, '.forge-work.json'),
    `${JSON.stringify({ project: RECORD_PROJECT, model: RECORD_MODEL, changeId: 'form-check' })}\n`,
    'utf8',
  );
}

async function buildTrainingModel(project: string): Promise<void> {
  await writeRecord(project);
  for (const args of COMMANDS) {
    const result = await runForm(project, args);
    if (result.code !== 0) {
      fail(`команда ${args.join(' ')} дала код ${result.code}\nstderr: ${result.stderr}`);
    }
  }
  const check = await runForm(project, ['check']);
  if (check.code !== 0) {
    fail(`check построенной модели дал код ${check.code}\nstderr: ${check.stderr}`);
  }
}

async function protoFiles(dir: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const name of await readdir(join(dir, 'proto'), { recursive: true })) {
    if (typeof name !== 'string' || !name.endsWith('.proto')) continue;
    files.set(name, await readFile(join(dir, 'proto', name), 'utf8'));
  }
  return files;
}

async function expectEqualFiles(actualDir: string, expectedDirLocal: string): Promise<void> {
  const actual = await protoFiles(actualDir);
  const expected = await protoFiles(expectedDirLocal);
  if (actual.size !== expected.size) {
    fail(`разное число proto-файлов: ${actual.size} и ${expected.size}`);
  }
  for (const [name, content] of actual) {
    if (expected.get(name) !== content) {
      fail(`proto-файл отличается: ${name}`);
    }
  }
}

/** Дерево результата: changelogs/ рекурсивно и opensearch/ — путь относительно корня -> содержимое. Эталон повторяет раскладку apply-data/. */
async function readResultTree(root: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  const walk = async (dir: string, prefix: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        await walk(join(dir, entry.name), `${prefix}${entry.name}/`);
      } else {
        files.set(`${prefix}${entry.name}`, await readFile(join(dir, entry.name), 'utf8'));
      }
    }
  };
  await walk(join(root, 'changelogs'), 'changelogs/');
  await walk(join(root, 'opensearch'), 'opensearch/');
  return files;
}

async function expectApplyDataMatches(project: string): Promise<void> {
  const output = await runTool('src/data-model/apply/cli.ts', [project]);
  if (output.code !== 0) {
    fail(`Инструмент вывода дал код ${output.code}\nstderr: ${output.stderr}`);
  }
  const actual = await readResultTree(join(project, 'apply-data'));
  const expected = await readResultTree(expectedDir);

  // Changelogs — с точностью до отметки времени, приём общего модуля.
  const changelogs = (files: ReadonlyMap<string, string>) =>
    new Map([...files].filter(([path]) => path.startsWith('changelogs/')));
  expectEqualUpToTimestamps(changelogs(actual), changelogs(expected), 'вывод', 'эталон');

  // Index JSON — байт в байт, как прежде.
  for (const [path, content] of expected) {
    if (!path.startsWith('opensearch/')) continue;
    if (actual.get(path) !== content) {
      fail(`Index JSON отличается от эталона: ${path}`);
    }
  }
}

async function expectVerify(project: string, target: 'postgresql' | 'opensearch'): Promise<void> {
  const args =
    target === 'postgresql'
      ? [project, '--target', 'postgresql', '--database', DATABASE_NAME]
      : [project, '--target', 'opensearch', '--index-prefix', INDEX_PREFIX];
  const result = await runTool('src/data-model/verification/cli.ts', args);
  const expectedLine = `Цель ${target}: сходится\n`;
  if (result.code !== 0 || result.stdout !== expectedLine) {
    fail(
      `сверка ${target} ожидала код 0 и «${expectedLine.trim()}», получила код ${result.code}\n` +
        `stdout: ${result.stdout}stderr: ${result.stderr}`,
    );
  }
}

async function expectDatabaseDropped(): Promise<void> {
  const client = new pg.Client({
    host: '127.0.0.1',
    port: Number(process.env.PG_PORT ?? 5432),
    user: 'postgres',
    password: process.env.POSTGRES_PASSWORD,
    database: 'postgres',
  });
  await client.connect();
  try {
    const result = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [DATABASE_NAME]);
    if (result.rowCount !== 0) {
      fail(`база ${DATABASE_NAME} не удалена после проверки`);
    }
  } finally {
    await client.end();
  }
}

async function main(): Promise<void> {
  requireSecrets();

  await mkdir(join(forgeRoot, '.tmp/form-check'), { recursive: true });
  const first = await mkdtemp(join(forgeRoot, '.tmp/form-check', 'first-'));
  const second = await mkdtemp(join(forgeRoot, '.tmp/form-check', 'second-'));

  try {
    // 1. Модель учебного проекта строится командами; check — 0.
    await buildTrainingModel(first);

    // 2. Данные наката построенной модели совпадают с эталоном байт в байт.
    await expectApplyDataMatches(first);

    // 3. Повторное построение в новом каталоге — те же proto-файлы байт в байт.
    await buildTrainingModel(second);
    await expectEqualFiles(first, second);

    // 4. Цепочка до схемы: накат в пустые службы и Сверка 3 по обеим целям.
    const applied = await applyTrainingProject({
      databaseName: DATABASE_NAME,
      indexPrefix: INDEX_PREFIX,
      projectDir: first,
    });
    try {
      await expectVerify(first, 'postgresql');
      await expectVerify(first, 'opensearch');
    } finally {
      await applied.cleanup();
    }
    await expectDatabaseDropped();
  } finally {
    await rm(join(forgeRoot, '.tmp/form-check'), { recursive: true, force: true });
  }

  console.log(
    `Проверка «рабочая» формирования пройдена: модель построена командами (${COMMANDS.length} шт.), ` +
      `данные наката совпали с эталоном, повторное построение воспроизведено, Сверка 3 сошлась, созданное удалено.`,
  );
}

await main();

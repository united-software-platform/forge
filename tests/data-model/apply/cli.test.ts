// Задача 3.1: CLI — коды возврата 0, 1 и 2, сообщение пустого модуля;
// повторный запуск даёт те же файлы с точностью до отметки времени —
// имена файлов называются заново по текущим часам Инструмента.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const cli = join(import.meta.dirname, '../../../src/data-model/apply/cli.ts');

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

function runCli(projectDir: string, env: NodeJS.ProcessEnv = process.env, extraArgs: readonly string[] = []): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, projectDir, ...extraArgs], { env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c: Buffer) => (stdout += c));
    child.stderr.on('data', (c: Buffer) => (stderr += c));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }));
  });
}

/** Дерево apply-data/ рекурсивно: относительный путь -> содержимое. */
async function readApplyData(project: string): Promise<Map<string, string>> {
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
  await walk(join(project, 'apply-data'), '');
  return files;
}

/** Замена отметок времени одним значением — в путях и содержимом. */
function normalized(files: ReadonlyMap<string, string>): Map<string, string> {
  const result = new Map<string, string>();
  for (const [path, content] of files) {
    result.set(
      path.replaceAll(/Version\d{14}/g, 'Version<отметка>'),
      content.replaceAll(/Version\d{14}/g, 'Version<отметка>'),
    );
  }
  return result;
}

test('учебный проект: код 0, корневой changelog записан, повторный запуск даёт те же файлы', async () => {
  const project = join(import.meta.dirname, '../../support/project');
  const first = await runCli(project);
  assert.equal(first.code, 0, first.stderr);

  const firstFiles = await readApplyData(project);
  assert.equal(firstFiles.has('changelogs/root-changelog.xml'), true, 'записан корневой changelog');
  assert.equal(
    [...firstFiles.keys()].some((path) => path.startsWith('changelogs/objects/tables/')),
    true,
    'записаны файлы changeset',
  );

  const second = await runCli(project);
  assert.equal(second.code, 0, second.stderr);
  assert.deepEqual(normalized(await readApplyData(project)), normalized(firstFiles));
});

test('случай ошибки: код 1, нарушение с файлом и строкой', async () => {
  const result = await runCli(join(import.meta.dirname, 'cases/unknown-reference'));
  assert.equal(result.code, 1);
  assert.match(result.stderr, /case\/model\.proto:\d+: .+неизвестную Сущность/);
});

test('Настроена одна цель: оставшийся forge.yaml не читается, записаны обе цели', async () => {
  const project = await mkdtemp(join(tmpdir(), 'forge-one-target-'));
  await cp(join(import.meta.dirname, '../../support/project'), project, {
    recursive: true,
    filter: (source) => !source.endsWith(join('support/project', 'apply-data')),
  });
  await writeFile(
    join(project, 'forge.yaml'),
    'targets:\n  postgresql:\n    schema: app\n',
    'utf8',
  );

  const result = await runCli(project);
  assert.equal(result.code, 0, result.stderr);
  const files = await readApplyData(project);
  assert.equal(files.has('changelogs/root-changelog.xml'), true, 'записан Liquibase changelog');
  assert.equal(
    [...files.keys()].some((path) => path.startsWith('changelogs/objects/tables/')),
    true,
    'записаны файлы changeset',
  );
  assert.equal(
    [...files.keys()].some((path) => path.startsWith('opensearch/')),
    true,
    'записаны файлы Index JSON',
  );
  for (const content of files.values()) {
    assert.doesNotMatch(content, /"app"\./, 'схема app из forge.yaml не применена');
  }

  await rm(project, { recursive: true, force: true });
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

test('--base-kit без значения: код 2', async () => {
  const project = join(import.meta.dirname, '../../support/project');
  const result = await runCli(project, process.env, ['--base-kit']);
  assert.equal(result.code, 2);
});

test('дублирующий --base-kit: код 2', async () => {
  const project = join(import.meta.dirname, '../../support/project');
  const result = await runCli(project, process.env, ['--base-kit', 'a', '--base-kit', 'b']);
  assert.equal(result.code, 2);
});

test('changeset базового комплекта не разбирается: код 1 с именем файла', async () => {
  const project = join(import.meta.dirname, '../../support/project');
  const baseKit = await mkdtemp(join(tmpdir(), 'forge-basekit-'));
  await mkdir(join(baseKit, 'changelogs/objects/tables'), { recursive: true });
  await writeFile(
    join(baseKit, 'changelogs/objects/tables/Version20261208000000_handwritten.sql'),
    '-- liquibase formatted sql\n\n-- changeset forge:handwritten logicalFilePath:changelogs/objects/tables/Version20261208000000_handwritten.sql\nCREATE TABLE hand_made ();\n-- rollback\n',
    'utf8',
  );
  const result = await runCli(project, process.env, ['--base-kit', baseKit]);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /Version20261208000000_handwritten\.sql:1: .*не разобран/);
});

test('черновик не отличается от базового комплекта: код 1, дополнений нет', async () => {
  const project = join(import.meta.dirname, '../../support/project');
  // Базовый комплект — вывод самого проекта прошлым запуском.
  const first = await runCli(project);
  assert.equal(first.code, 0, first.stderr);
  const baseKit = await mkdtemp(join(tmpdir(), 'forge-basekit-'));
  await cp(join(project, 'apply-data/changelogs'), join(baseKit, 'changelogs'), { recursive: true });

  const result = await runCli(project, process.env, ['--base-kit', baseKit]);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /Дополнений нет/);
});

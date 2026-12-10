// Задача 2.1: сценарий экспорта комплекта — на подставном источнике
// раскладки и настоящем писателе во временный каталог. Файлы копируются
// байт-в-байт с теми же относительными путями; неполные Данные наката —
// отказ с именем отсутствующего; пакеты драйвера уходят с контрольными
// суммами; без драйвера — ошибка окружения с подсказкой; манифест
// перечисляет каждый файл с SHA-256 и размером, команды наката
// и параметры потребителя.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ExportApplyDataKitUseCase } from '../../../src/data-model/apply/application/export-apply-data-kit-use-case.ts';
import type { ApplyDataLayoutSource, KitFile } from '../../../src/data-model/apply/application/contracts.ts';
import { DirectoryKitWriter } from '../../../src/data-model/apply/infrastructure/kit/writer.ts';
import { EnvironmentError } from '../../../src/data-model/shared/index.ts';

const BINARY_BYTES = Uint8Array.from(Array.from({ length: 256 }, (_, i) => i));

function dataFile(path: string, bytes: Uint8Array = new TextEncoder().encode(`содержимое ${path}\n`)): KitFile {
  return { path, bytes };
}

function driverFile(name: string): KitFile {
  return { path: `liquibase_libs/${name}`, bytes: new TextEncoder().encode(`jar-bytes-${name}`) };
}

function fullLayout(): { dataFiles: KitFile[]; driverFiles: KitFile[] } {
  return {
    dataFiles: [
      dataFile('changelogs/root-changelog.xml'),
      dataFile('changelogs/objects/types/Version20261210000000_create_type_status.sql'),
      dataFile('changelogs/objects/tables/Version20261210000100_create_table_order.sql', BINARY_BYTES),
      dataFile('opensearch/order.json'),
    ],
    driverFiles: [driverFile('postgresql-42.7.14.jar')],
  };
}

function fakeSource(layout: { dataFiles: KitFile[]; driverFiles: KitFile[] }): ApplyDataLayoutSource {
  return { read: async () => layout };
}

async function makeDest(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'forge-kit-usecase-'));
}

test('полная раскладка: комплект записан байт-в-байт с теми же путями', async () => {
  const dest = await makeDest();
  const layout = fullLayout();
  const useCase = new ExportApplyDataKitUseCase({
    layoutSource: fakeSource(layout),
    kitWriter: new DirectoryKitWriter(dest),
  });

  const output = await useCase.execute({ origin: 'учебный снимок' });
  assert.equal(output.status, 'written');

  for (const file of layout.dataFiles) {
    const written = await readFile(join(dest, file.path));
    assert.ok(written.equals(file.bytes), `байт-в-байт: ${file.path}`);
  }
  for (const file of layout.driverFiles) {
    const written = await readFile(join(dest, file.path));
    assert.ok(written.equals(file.bytes), `байт-в-байт: ${file.path}`);
  }
});

test('манифест: каждый файл с SHA-256 и размером, команды наката и параметры потребителя', async () => {
  const dest = await makeDest();
  const layout = fullLayout();
  const useCase = new ExportApplyDataKitUseCase({
    layoutSource: fakeSource(layout),
    kitWriter: new DirectoryKitWriter(dest),
  });

  const output = await useCase.execute({ origin: 'учебный снимок' });
  assert.equal(output.status, 'written');
  if (output.status !== 'written') return;
  const { manifest } = output;

  assert.equal(manifest.origin, 'учебный снимок');
  const expectedFiles = [
    ...layout.dataFiles.map((f) => f.path),
    ...layout.driverFiles.map((f) => f.path),
    'README.md',
    'apply.sh',
  ].sort();
  assert.deepEqual(
    manifest.files.map((f) => f.path).sort(),
    expectedFiles,
    'манифест перечисляет каждый файл комплекта',
  );

  for (const entry of manifest.files) {
    const bytes = await readFile(join(dest, entry.path));
    assert.equal(entry.sha256, createHash('sha256').update(bytes).digest('hex'), entry.path);
    assert.equal(entry.size, bytes.length, entry.path);
  }

  assert.equal(manifest.applyCommands.length, 2);
  assert.ok(manifest.applyCommands.some((c) => c.target === 'postgresql' && c.command.includes('liquibase update')));
  assert.ok(manifest.applyCommands.some((c) => c.target === 'opensearch' && c.command.includes('PUT')));
  assert.ok(manifest.consumerParameters.length >= 9, 'параметры потребителя названы');
  assert.ok(manifest.consumerParameters.some((p) => p.name === 'LIQUIBASE_COMMAND_PASSWORD'));
  const writtenManifest = JSON.parse(await readFile(join(dest, 'manifest.json'), 'utf8'));
  assert.deepEqual(writtenManifest.files, manifest.files);
});

test('нет корневого changelog — отказ с именем отсутствующего, ничего не записано', async () => {
  const dest = await makeDest();
  const useCase = new ExportApplyDataKitUseCase({
    layoutSource: fakeSource({ dataFiles: [dataFile('opensearch/order.json')], driverFiles: [driverFile('postgresql.jar')] }),
    kitWriter: new DirectoryKitWriter(dest),
  });

  const output = await useCase.execute({ origin: 'x' });
  assert.deepEqual(output, { status: 'incomplete', missing: 'changelogs/root-changelog.xml' });
  assert.deepEqual(await readdir(dest), [], 'комплект не записан');
});

test('нет Index JSON — отказ с именем отсутствующего', async () => {
  const dest = await makeDest();
  const useCase = new ExportApplyDataKitUseCase({
    layoutSource: fakeSource({ dataFiles: [dataFile('changelogs/root-changelog.xml')], driverFiles: [driverFile('postgresql.jar')] }),
    kitWriter: new DirectoryKitWriter(dest),
  });

  const output = await useCase.execute({ origin: 'x' });
  assert.deepEqual(output, { status: 'incomplete', missing: 'opensearch/*.json' });
});

test('пакеты драйвера не подготовлены — ошибка окружения с подсказкой', async () => {
  const dest = await makeDest();
  const useCase = new ExportApplyDataKitUseCase({
    layoutSource: {
      read: async () => {
        throw new EnvironmentError('пакеты драйвера не подготовлены: каталог liquibase_libs пуст; подготовка — mise run model-apply-data-setup');
      },
    },
    kitWriter: new DirectoryKitWriter(dest),
  });

  await assert.rejects(useCase.execute({ origin: 'x' }), /liquibase_libs.*model-apply-data-setup/s);
});

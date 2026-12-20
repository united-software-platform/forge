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
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ExportApplyDataKitUseCase } from '../../../src/data-model/apply/application/export-apply-data-kit-use-case.ts';
import { AssembleKitDataUseCase } from '../../../src/data-model/apply/application/assemble-kit-data-use-case.ts';
import type { ApplyDataLayoutSource, KitFile } from '../../../src/data-model/apply/application/contracts.ts';
import { DirectoryKitWriter } from '../../../src/data-model/apply/infrastructure/kit/writer.ts';
import { createApplyDataKitDataExport, createApplyDataKitExport } from '../../../src/data-model/apply/index.ts';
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
  const opensearchCommand = manifest.applyCommands.find((c) => c.target === 'opensearch');
  assert.ok(opensearchCommand !== undefined, 'команда цели opensearch названа');
  assert.ok(opensearchCommand.command.includes('HEAD'), 'команда цели opensearch описывает HEAD');
  assert.ok(opensearchCommand.command.includes('404'), 'команда цели opensearch называет код 404');
  assert.ok(opensearchCommand.command.includes('PUT'), 'команда цели opensearch описывает PUT');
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

// Задача 4.1 (model-versioning), задача 4.4 (s3-layout-3): сборка данных
// комплекта публичным входом — те же данные, что полному комплекту в каталог;
// локальные пакеты драйвера не нужны.
test('данные входа равны данным полного комплекта в каталоге', async () => {
  const root = await mkdtemp(join(tmpdir(), 'forge-kit-memory-'));
  try {
    const project = join(root, 'проект');
    const libs = join(root, 'liquibase_libs');
    await mkdir(join(project, 'apply-data/changelogs/objects/types'), { recursive: true });
    await mkdir(join(project, 'apply-data/opensearch'), { recursive: true });
    await mkdir(libs, { recursive: true });
    await writeFile(join(project, 'apply-data/changelogs/root-changelog.xml'), '<databaseChangeLog/>');
    await writeFile(join(project, 'apply-data/changelogs/objects/types/Version20261219000000_create_type_role.sql'), 'CREATE TYPE;\n');
    await writeFile(join(project, 'apply-data/opensearch/order.json'), '{"properties":{}}');
    await writeFile(join(libs, 'postgresql-42.7.14.jar'), 'jar-bytes');

    const dest = await mkdtemp(join(tmpdir(), 'forge-kit-dest-'));
    try {
      const directoryExport = createApplyDataKitExport({ resultDir: project, liquibaseLibsDir: libs, destDir: dest });
      const directoryOutput = await directoryExport.execute({ origin: 'models/experience/kwork/versions/1' });
      assert.equal(directoryOutput.status, 'written');

      const dataExport = createApplyDataKitDataExport({ resultDir: project });
      const dataOutput = await dataExport.execute({});
      assert.equal(dataOutput.status, 'assembled');
      if (dataOutput.status !== 'assembled') return;

      const dataPaths = dataOutput.files.map((file) => file.path).sort();
      const kitDataPaths = (await readdir(dest, { recursive: true, withFileTypes: true }))
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name).slice(dest.length + 1))
        .filter((path) => path.startsWith('changelogs/') || path.startsWith('opensearch'))
        .sort();
      assert.deepEqual(dataPaths, kitDataPaths, 'перечни данных равны');
      for (const file of dataOutput.files) {
        const onDisk = await readFile(join(dest, file.path));
        assert.ok(onDisk.equals(file.bytes), `байты равны: ${file.path}`);
      }
    } finally {
      await rm(dest, { recursive: true, force: true });
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

/** Раскладка с базовым комплектом: файлы вывода-дополнений и файлы базового. */
function baseKitLayout(): {
  readonly dataFiles: readonly KitFile[];
  readonly driverFiles: readonly KitFile[];
  readonly baseKitFiles: readonly KitFile[];
} {
  return {
    dataFiles: [
      dataFile('changelogs/root-changelog.xml', new TextEncoder().encode('<databaseChangeLog/>')),
      dataFile('changelogs/objects/types/Version20261211000000_update_type_role_add_value_role_guest.sql'),
      dataFile('changelogs/objects/tables/Version20261211000200_create_table_shipment.sql'),
      dataFile('opensearch/order.json', new TextEncoder().encode('{"mappings":{"properties":{"a":{}}}}')),
      dataFile('opensearch/shipment.json'),
      dataFile('opensearch-mapping/order.json', new TextEncoder().encode('{\n  "properties": {\n    "vip": {\n      "type": "boolean"\n    }\n  }\n}\n')),
    ],
    driverFiles: [driverFile('postgresql-42.7.14.jar')],
    baseKitFiles: [
      dataFile('changelogs/root-changelog.xml', new TextEncoder().encode('<databaseChangeLog-прошлый/>')),
      dataFile('changelogs/objects/types/Version20261210000000_create_type_role.sql', BINARY_BYTES),
      dataFile('changelogs/objects/tables/Version20261210000100_create_table_order.sql'),
      dataFile('opensearch/order.json', new TextEncoder().encode('{"mappings":{"properties":{"старое":{}}}}')),
      dataFile('opensearch-mapping/order.json', new TextEncoder().encode('{\n  "properties": {\n    "note": {\n      "type": "text"\n    }\n  }\n}\n')),
    ],
  };
}

test('комплект с базовым комплектом: changeset на прежних путях, дополнения рядом, корень по видам', async () => {
  const dest = await makeDest();
  const layout = baseKitLayout();
  const useCase = new ExportApplyDataKitUseCase({
    layoutSource: { read: async () => layout },
    kitWriter: new DirectoryKitWriter(dest),
  });

  const output = await useCase.execute({ origin: 'версия 3', expectsBaseKit: true });
  assert.equal(output.status, 'written');

  // Changeset базового комплекта — байт-в-байт на прежних путях.
  const baseChangeset = layout.baseKitFiles.find((file) => file.path.endsWith('create_type_role.sql'));
  const writtenBase = await readFile(join(dest, 'changelogs/objects/types/Version20261210000000_create_type_role.sql'));
  assert.ok(writtenBase.equals(Buffer.from(baseChangeset?.bytes ?? new Uint8Array())), 'байты базового changeset');

  // Корневой changelog — заново по непустым видам объединения, не из базового.
  const root = await readFile(join(dest, 'changelogs/root-changelog.xml'), 'utf8');
  assert.match(root, /objects\/types/);
  assert.match(root, /objects\/tables/);
  assert.doesNotMatch(root, /databaseChangeLog-прошлый/);

  // Дополнения mapping — одним файлом со свойствами обоих.
  const mapping = JSON.parse(await readFile(join(dest, 'opensearch-mapping/order.json'), 'utf8'));
  assert.deepEqual(Object.keys(mapping.properties), ['note', 'vip']);

  // Манифест перечисляет всё без дублей путей.
  const paths = (await readdir(dest, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(dest.length + 1));
  assert.equal(new Set(paths).size, paths.length, 'дублей путей нет');
});

test('базовый комплект неполон — отказ с именем отсутствующего', async () => {
  const dest = await makeDest();
  const layout = baseKitLayout();
  const useCase = new ExportApplyDataKitUseCase({
    layoutSource: {
      read: async () => ({
        dataFiles: layout.dataFiles,
        driverFiles: layout.driverFiles,
        baseKitFiles: layout.baseKitFiles.filter((file) => file.path !== 'changelogs/root-changelog.xml'),
      }),
    },
    kitWriter: new DirectoryKitWriter(dest),
  });

  const output = await useCase.execute({ origin: 'x', expectsBaseKit: true });
  assert.deepEqual(output, { status: 'incomplete', missing: 'базового комплекта — changelogs/root-changelog.xml' });
  assert.deepEqual(await readdir(dest), [], 'комплект не записан');
});

test('без базового комплекта комплект байт-в-байт прежний', async () => {
  const dest = await makeDest();
  const layout = fullLayout();
  const useCase = new ExportApplyDataKitUseCase({
    layoutSource: fakeSource(layout),
    kitWriter: new DirectoryKitWriter(dest),
  });

  const output = await useCase.execute({ origin: 'снимок' });
  assert.equal(output.status, 'written');
  for (const file of layout.dataFiles) {
    const written = await readFile(join(dest, file.path));
    assert.ok(written.equals(file.bytes), `байт-в-байт: ${file.path}`);
  }
});

// Задача 7.2 изменения apply-data-per-project: упаковка не зависит
// от проекта — комплекты двух проектов несут одни и те же README.md,
// apply.sh и liquibase_libs/; происхождение называет манифест,
// не инструкция.
test('Упаковка одна на два проекта', async () => {
  const root = await mkdtemp(join(tmpdir(), 'forge-kit-two-'));
  try {
    const libs = join(root, 'liquibase_libs');
    await mkdir(libs, { recursive: true });
    await writeFile(join(libs, 'postgresql-42.7.14.jar'), 'jar-bytes');

    const kits: string[] = [];
    for (const [index, [projectName, indexBody]] of [['experience', '{"a":1}'], ['orders', '{"b":2}']].entries()) {
      const project = join(root, `проект-${projectName}`);
      await mkdir(join(project, 'apply-data/changelogs'), { recursive: true });
      await mkdir(join(project, 'apply-data/opensearch'), { recursive: true });
      await writeFile(join(project, 'apply-data/changelogs/root-changelog.xml'), `<databaseChangeLog-${index}/>`);

      await writeFile(join(project, 'apply-data/changelogs', `Version2026121900000${index}_create_table_t${index}.sql`), 'CREATE TABLE;\n');
      await writeFile(join(project, 'apply-data/opensearch', `index${index}.json`), indexBody);

      const dest = join(root, `комплект-${projectName}`);
      const useCase = createApplyDataKitExport({ resultDir: project, liquibaseLibsDir: libs, destDir: dest });
      const output = await useCase.execute({ origin: `models/${projectName}@${'a'.repeat(64)}` });
      assert.equal(output.status, 'written');
      kits.push(dest);
    }

    for (const packagingPath of ['README.md', 'apply.sh', 'liquibase_libs/postgresql-42.7.14.jar']) {
      const first = await readFile(join(kits[0], packagingPath));
      const second = await readFile(join(kits[1], packagingPath));
      assert.ok(first.equals(second), `упаковка различается между проектами: ${packagingPath}`);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('Происхождение', async () => {
  const root = await mkdtemp(join(tmpdir(), 'forge-kit-origin-'));
  try {
    const project = join(root, 'проект');
    const libs = join(root, 'liquibase_libs');
    await mkdir(join(project, 'apply-data/changelogs'), { recursive: true });
    await mkdir(join(project, 'apply-data/opensearch'), { recursive: true });
    await mkdir(libs, { recursive: true });
    await writeFile(join(project, 'apply-data/changelogs/root-changelog.xml'), '<databaseChangeLog/>');
    await writeFile(join(project, 'apply-data/opensearch', 'order.json'), '{"properties":{}}');
    await writeFile(join(libs, 'postgresql-42.7.14.jar'), 'jar-bytes');

    const dest = join(root, 'комплект');
    const useCase = createApplyDataKitExport({ resultDir: project, liquibaseLibsDir: libs, destDir: dest });
    const output = await useCase.execute({ origin: 'models/experience/kwork/versions/3' });
    assert.equal(output.status, 'written');
    if (output.status !== 'written') return;

    const readme = await readFile(join(dest, 'README.md'), 'utf8');
    assert.doesNotMatch(readme, /kwork/, 'README не называет модель');
    assert.doesNotMatch(readme, /models\//, 'README не называет адрес публикации');
    assert.doesNotMatch(readme, /Происхождение/, 'README не называет происхождение');
    assert.equal(output.manifest.origin, 'models/experience/kwork/versions/3', 'манифест называет происхождение');
    const writtenManifest = JSON.parse(await readFile(join(dest, 'manifest.json'), 'utf8'));
    assert.equal(writtenManifest.origin, 'models/experience/kwork/versions/3');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// Задача 4.4 изменения s3-layout-3: публичный вход сборки данных комплекта —
// данные без упаковки, локальные пакеты драйвера не нужны.
test('данные комплекта без liquibase_libs: тот же перечень, что полному комплекту', async () => {
  const root = await mkdtemp(join(tmpdir(), 'forge-kit-data-'));
  try {
    const project = join(root, 'проект');
    await mkdir(join(project, 'apply-data/changelogs/objects/types'), { recursive: true });
    await mkdir(join(project, 'apply-data/opensearch'), { recursive: true });
    await writeFile(join(project, 'apply-data/changelogs/root-changelog.xml'), '<databaseChangeLog/>');
    await writeFile(join(project, 'apply-data/changelogs/objects/types/Version20261219000000_create_type_role.sql'), 'CREATE TYPE;\n');
    await writeFile(join(project, 'apply-data/opensearch', 'order.json'), '{"properties":{}}');

    const dataExport = createApplyDataKitDataExport({ resultDir: project });
    const output = await dataExport.execute({});
    assert.equal(output.status, 'assembled');
    if (output.status !== 'assembled') return;
    assert.deepEqual(
      output.files.map((file) => file.path),
      [
        'changelogs/objects/types/Version20261219000000_create_type_role.sql',
        'changelogs/root-changelog.xml',
        'opensearch/order.json',
      ],
      'данные без упаковки и манифеста',
    );
    for (const packagingPath of ['README.md', 'apply.sh', 'liquibase_libs/…', 'manifest.json']) {
      assert.equal(output.files.some((file) => file.path === packagingPath), false);
    }

    const incomplete = new AssembleKitDataUseCase({
      dataSource: {
        read: async () => ({ dataFiles: [dataFile('opensearch/order.json')] }),
      },
      dataAssembler: { assemble: (contents) => [...contents.dataFiles] },
    });
    assert.deepEqual(await incomplete.execute({}), { status: 'incomplete', missing: 'changelogs/root-changelog.xml' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

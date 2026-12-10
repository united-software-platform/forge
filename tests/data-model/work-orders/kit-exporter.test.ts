// Задача 5.6: экспортёр комплекта — адаптер порта Приложения к сценарию
// «Наката» из публичного входа: на снимке получается kit/ с манифестом,
// повторный вызов не пересобирает, без Данных наката возвращает отказ;
// каталог вне корней — отказ и ничего не записано.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkOrder } from '../../../src/data-model/work-orders/domain/work-order.ts';
import { FileWorkOrderRepository } from '../../../src/data-model/work-orders/infrastructure/files/repository.ts';
import { FileWorkOrderStore, runDirPath } from '../../../src/data-model/work-orders/infrastructure/files/store.ts';
import { WorkOrderKitExporter } from '../../../src/data-model/work-orders/infrastructure/kit-exporter.ts';

async function sandbox(): Promise<{ workOrdersDir: string; libsDir: string; snapshotDir: string; destRoot: string }> {
  const base = await mkdtemp(join(tmpdir(), 'forge-wo-kit-'));
  const workOrdersDir = join(base, 'work-orders');
  const libsDir = join(base, 'liquibase_libs');
  const destRoot = join(base, 'dest-root');
  await mkdir(libsDir, { recursive: true });
  await mkdir(destRoot, { recursive: true });
  await writeFile(join(libsDir, 'postgresql-42.7.14.jar'), 'probe-jar');

  const wo = WorkOrder.create('wo-1', 'Модель заказов', {
    project: '.tmp/model-change',
    package: '',
    database: 'forge_verification',
    index_prefix: 'forge_verification_',
    max_attempts: 3,
    insecure_tls: true,
  });
  wo.start();
  await new FileWorkOrderRepository(workOrdersDir).save(wo);

  const snapshotDir = join(runDirPath(workOrdersDir, 'wo-1', 1), 'apply-data');
  await mkdir(join(snapshotDir, 'changelogs'), { recursive: true });
  await mkdir(join(snapshotDir, 'opensearch'), { recursive: true });
  await writeFile(join(snapshotDir, 'changelogs/root-changelog.xml'), 'root\n');
  await writeFile(join(snapshotDir, 'opensearch/order.json'), '{}\n');
  return { workOrdersDir, libsDir, snapshotDir, destRoot };
}

test('на снимке получается kit/ с манифестом; повторный вызов не пересобирает', async () => {
  const box = await sandbox();
  const exporter = new WorkOrderKitExporter({ workOrdersDir: box.workOrdersDir, liquibaseLibsDir: box.libsDir });

  const first = await exporter.export({ workOrderId: 'wo-1', runNumber: 1, dest: undefined, destRoots: [] });
  assert.equal(first.status, 'kit');
  if (first.status !== 'kit') return;
  assert.equal(first.kit.writtenTo, null);
  assert.ok(first.kit.manifestFiles.some((file) => file.path === 'changelogs/root-changelog.xml'));
  assert.ok(first.kit.manifestFiles.some((file) => file.path === 'liquibase_libs/postgresql-42.7.14.jar'));
  assert.ok(first.kit.textFiles?.some((file) => file.path === 'opensearch/order.json'));
  assert.equal(first.kit.textFiles?.some((file) => file.path.startsWith('liquibase_libs/')), false, 'драйвер — только записью на диск');

  const kitManifestPath = join(runDirPath(box.workOrdersDir, 'wo-1', 1), 'kit/manifest.json');
  const before = (await stat(kitManifestPath)).mtimeMs;
  await new Promise((resolve) => setTimeout(resolve, 20));
  const second = await exporter.export({ workOrderId: 'wo-1', runNumber: 1, dest: undefined, destRoots: [] });
  assert.equal(second.status, 'kit');
  const after = (await stat(kitManifestPath)).mtimeMs;
  assert.equal(after, before, 'повторный вызов не пересобирает комплект');
});

test('запись в каталог внутри корня — копия со сверкой контрольных сумм', async () => {
  const box = await sandbox();
  const exporter = new WorkOrderKitExporter({ workOrdersDir: box.workOrdersDir, liquibaseLibsDir: box.libsDir });
  const dest = join(box.destRoot, 'kit');

  const output = await exporter.export({ workOrderId: 'wo-1', runNumber: 1, dest, destRoots: [box.destRoot] });
  assert.equal(output.status, 'kit');
  if (output.status !== 'kit') return;
  assert.equal(output.kit.writtenTo, dest);
  const source = await readFile(join(box.snapshotDir, 'changelogs/root-changelog.xml'));
  const copied = await readFile(join(dest, 'changelogs/root-changelog.xml'));
  assert.ok(source.equals(copied), 'копия байт-в-байт');
});

test('каталог вне корней — отказ и ничего не записано', async () => {
  const box = await sandbox();
  const exporter = new WorkOrderKitExporter({ workOrdersDir: box.workOrdersDir, liquibaseLibsDir: box.libsDir });
  const outside = await mkdtemp(join(tmpdir(), 'forge-wo-outside-'));

  const output = await exporter.export({ workOrderId: 'wo-1', runNumber: 1, dest: join(outside, 'kit'), destRoots: [box.destRoot] });
  assert.equal(output.status, 'refused');
  assert.match(output.status === 'refused' ? output.reason : '', /вне разрешённых корней/);
  assert.deepEqual(await readFile(join(outside, 'kit/manifest.json'), 'utf8').catch(() => 'нет'), 'нет');

  // Пустые корни — любой каталог отвергается.
  const refused = await exporter.export({ workOrderId: 'wo-1', runNumber: 1, dest: join(box.destRoot, 'kit2'), destRoots: [] });
  assert.equal(refused.status, 'refused');
});

test('без снимка Данных наката — отказ', async () => {
  const box = await sandbox();
  const store = new FileWorkOrderStore(box.workOrdersDir);
  const record = (await store.load('wo-1'))!;
  const exporter = new WorkOrderKitExporter({ workOrdersDir: box.workOrdersDir, liquibaseLibsDir: box.libsDir });
  const output = await exporter.export({ workOrderId: record.id, runNumber: 2, dest: undefined, destRoots: [] });
  assert.equal(output.status, 'refused');
  assert.match(output.status === 'refused' ? output.reason : '', /снимка Данных наката нет/);
});

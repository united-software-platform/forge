// Задача 3.3 (work-order-remote-parity): файловые реализации портов
// стоп-знака и остановки — снимок читается путями относительно проекта
// и с контрольными суммами, чужой вопрос и недописанный снимок — отказ
// с причиной из журнала; сигнал остановки пишется атомарно, и выход сеанса
// ждётся по записи process-exit в журнале запуска.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileStopSignFilesReader } from '../../../src/data-model/work-orders/infrastructure/files/stop-sign-files.ts';
import { FileStopSignal } from '../../../src/data-model/work-orders/infrastructure/files/stop-signal.ts';

interface Sandbox {
  readonly workOrdersDir: string;
  readonly runDir: string;
}

async function sandbox(): Promise<Sandbox> {
  const base = await mkdtemp(join(tmpdir(), 'forge-wo-stopsign-'));
  const workOrdersDir = join(base, 'work-orders');
  const runDir = join(workOrdersDir, 'wo-1', 'runs', '1');
  const snapshotDir = join(runDir, 'stops', 'q-1');
  await mkdir(join(snapshotDir, 'proto/forge/model'), { recursive: true });
  await mkdir(join(snapshotDir, 'apply-data/changelogs'), { recursive: true });
  await writeFile(join(snapshotDir, 'buf.yaml'), 'version: v2\n');
  await writeFile(join(snapshotDir, 'proto/forge/model/model.proto'), 'syntax = "proto3";\n');
  await writeFile(join(snapshotDir, 'apply-data/changelogs/root-changelog.xml'), '<databaseChangeLog/>\n');
  // Недописанный снимок — промежуточный каталог с другим именем.
  await mkdir(join(runDir, 'stops', 'q-2.tmp'), { recursive: true });
  await writeFile(join(runDir, 'stops', 'q-2.tmp', 'buf.yaml'), 'недописанный снимок\n');
  return { workOrdersDir, runDir };
}

test('читатель: пути относительно проекта, суммы и размеры совпадают с файлами', async () => {
  const box = await sandbox();
  const reader = new FileStopSignFilesReader(box.workOrdersDir);
  const read = await reader.read({ workOrderId: 'wo-1', runNumber: 1, questionId: 'q-1' });
  assert.equal(read.status, 'files');
  if (read.status !== 'files') return;

  assert.deepEqual(
    read.draft.map((file) => file.path),
    ['buf.yaml', 'proto/forge/model/model.proto'],
  );
  assert.deepEqual(
    read.applyData.map((file) => file.path),
    ['apply-data/changelogs/root-changelog.xml'],
  );

  const proto = read.draft.find((file) => file.path === 'proto/forge/model/model.proto');
  assert.ok(proto !== undefined);
  assert.equal(proto.content, 'syntax = "proto3";\n');
  assert.equal(proto.sha256, createHash('sha256').update('syntax = "proto3";\n', 'utf8').digest('hex'));
  assert.equal(proto.size, Buffer.byteLength('syntax = "proto3";\n', 'utf8'));

  const changelog = read.applyData.find((file) => file.path === 'apply-data/changelogs/root-changelog.xml');
  assert.ok(changelog !== undefined);
  assert.equal(changelog.sha256, createHash('sha256').update('<databaseChangeLog/>\n', 'utf8').digest('hex'));
});

test('читатель: вопрос чужого запуска — отказ с причиной', async () => {
  const box = await sandbox();
  const reader = new FileStopSignFilesReader(box.workOrdersDir);
  const read = await reader.read({ workOrderId: 'wo-1', runNumber: 1, questionId: 'q-9' });
  assert.equal(read.status, 'refused');
  if (read.status === 'refused') {
    assert.match(read.reason, /не сделан/);
  }
});

test('читатель: недописанный снимок не читается — итогового каталога нет', async () => {
  const box = await sandbox();
  const reader = new FileStopSignFilesReader(box.workOrdersDir);
  // Есть только промежуточный каталог q-2.tmp — чтение q-2 отказывает.
  const read = await reader.read({ workOrderId: 'wo-1', runNumber: 1, questionId: 'q-2' });
  assert.equal(read.status, 'refused');
});

test('читатель: неудачная съёмка — причина из журнала', async () => {
  const box = await sandbox();
  await writeFile(
    join(box.runDir, 'stream.ndjson'),
    `${JSON.stringify({ supervisor: 'stop-snapshot', ts: 1, question: 'q-3', stopSign: 2, error: 'Error: ENOENT buf.yaml' })}\n`,
  );
  const reader = new FileStopSignFilesReader(box.workOrdersDir);
  const read = await reader.read({ workOrderId: 'wo-1', runNumber: 1, questionId: 'q-3' });
  assert.equal(read.status, 'refused');
  if (read.status === 'refused') {
    assert.match(read.reason, /ENOENT buf\.yaml/);
  }
});

test('сигнал: stop.requested пишется атомарно, временного файла не остаётся', async () => {
  const box = await sandbox();
  const signal = new FileStopSignal(box.workOrdersDir);
  await signal.request('wo-1', 1);
  assert.notEqual(await stat(join(box.runDir, 'stop.requested')).catch(() => undefined), undefined);
  const names = await readdir(box.runDir);
  assert.equal(names.some((name) => name.endsWith('.tmp')), false);
});

test('сигнал: выход ждётся по записи process-exit, без неё время истекает', async () => {
  const box = await sandbox();
  const signal = new FileStopSignal(box.workOrdersDir);
  assert.equal(await signal.awaitExited('wo-1', 1, 1), false, 'журнала нет — время истекло');

  await writeFile(
    join(box.runDir, 'stream.ndjson'),
    `${JSON.stringify({ supervisor: 'heartbeat', ts: 1 })}\n${JSON.stringify({ supervisor: 'process-exit', ts: 2, code: 0, signal: null })}\n`,
  );
  assert.equal(await signal.awaitExited('wo-1', 1, 1_000), true, 'запись выхода найдена');
});

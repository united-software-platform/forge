// Задача 5.1: файловые реализации — запись order.json через временный файл
// и переименование со сверкой редакции, чтение журнала со смещения только
// по целым строкам, сигнал решения файлом. Пробы — на временных каталогах.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkOrder } from '../../../src/data-model/work-orders/domain/work-order.ts';
import type { WorkOrderRecord } from '../../../src/data-model/work-orders/domain/work-order.ts';
import { WorkOrderRevisionConflict } from '../../../src/data-model/work-orders/application/contracts.ts';
import { FileWorkOrderRepository } from '../../../src/data-model/work-orders/infrastructure/files/repository.ts';
import { FileWorkOrderStore, runDirPath } from '../../../src/data-model/work-orders/infrastructure/files/store.ts';
import { FileJournalReader } from '../../../src/data-model/work-orders/infrastructure/files/journal-reader.ts';
import { FileDecisionSignal } from '../../../src/data-model/work-orders/infrastructure/files/decision-signal.ts';

function order(id: string): WorkOrder {
  return WorkOrder.create(id, 'Модель заказов', {
    project: '.tmp/model-change',
    package: '',
    database: 'forge_verification',
    index_prefix: 'forge_verification_',
    max_attempts: 3,
    insecure_tls: true,
  });
}

async function makeDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'forge-wo-files-'));
}

test('запись: order.json целиком, редакция растёт, чтение возвращает запись', async () => {
  const dir = await makeDir();
  const repository = new FileWorkOrderRepository(dir);
  const store = new FileWorkOrderStore(dir);
  const wo = order('wo-1');

  await repository.save(wo);
  const loaded = await store.load('wo-1');
  assert.equal(loaded?.state, 'created');
  assert.equal(loaded?.revision, 1);
  assert.equal(loaded?.intent, 'Модель заказов');

  const again = WorkOrder.fromRecord(loaded!);
  again.start();
  await repository.save(again);
  assert.equal((await store.load('wo-1'))?.revision, 2);
  assert.equal((await store.load('wo-1'))?.state, 'running');
  // Временных файлов рядом с записью не осталось.
  assert.deepEqual((await readdir(join(dir, 'wo-1'))).filter((name) => name.includes('.tmp')), []);
});

test('конфликт редакций обнаружен: запись по устаревшей редакции отвергается', async () => {
  const dir = await makeDir();
  const repository = new FileWorkOrderRepository(dir);
  const store = new FileWorkOrderStore(dir);

  const first = order('wo-1');
  await repository.save(first);
  const stale = WorkOrder.fromRecord((await store.load('wo-1'))!);

  const other = WorkOrder.fromRecord((await store.load('wo-1'))!);
  other.start();
  await repository.save(other); // редакция ушла вперёд

  stale.start();
  await assert.rejects(repository.save(stale), WorkOrderRevisionConflict);
  // Ничего не затёрто: состояние победившей записи живо.
  assert.equal((await store.load('wo-1'))?.state, 'running');
});

test('list: записи всех нарядов каталога', async () => {
  const dir = await makeDir();
  const repository = new FileWorkOrderRepository(dir);
  await repository.save(order('wo-1'));
  await repository.save(order('wo-2'));
  const store = new FileWorkOrderStore(dir);
  assert.deepEqual((await store.list()).map((record) => record.id).sort(), ['wo-1', 'wo-2']);
});

test('журнал: чтение со смещения только по целым строкам, недописанная строка не читается', async () => {
  const dir = await makeDir();
  const repository = new FileWorkOrderRepository(dir);
  const wo = order('wo-1');
  wo.start();
  await repository.save(wo);
  const record: WorkOrderRecord = { ...(await new FileWorkOrderStore(dir).load('wo-1'))! };

  const journalPath = join(runDirPath(dir, 'wo-1', 1), 'stream.ndjson');
  const { mkdir } = await import('node:fs/promises');
  await mkdir(join(runDirPath(dir, 'wo-1', 1)), { recursive: true });
  const heartbeatA = JSON.stringify({ supervisor: 'heartbeat', ts: 1 });
  const heartbeatB = JSON.stringify({ supervisor: 'heartbeat', ts: 2 });
  // Две целые строки и недописанный хвост.
  await writeFile(journalPath, `${heartbeatA}\n${heartbeatB}\n{"supervisor":"heart`);

  const reader = new FileJournalReader(dir);
  const first = await reader.read(record);
  assert.equal(first.records.length, 2);
  assert.equal(first.records[0].supervisorAt, 1);
  assert.equal(first.endOffset, Buffer.byteLength(`${heartbeatA}\n${heartbeatB}\n`, 'utf8'));

  // Дочитывание с новой точки: хвост дописан — читается целиком.
  const advanced: WorkOrderRecord = { ...record, foldOffset: first.endOffset };
  await writeFile(journalPath, `${heartbeatA}\n${heartbeatB}\n{"supervisor":"heartbeat","ts":3}\n`, { flag: 'w' });
  const second = await reader.read(advanced);
  assert.equal(second.records.length, 1);
  assert.equal(second.records[0].supervisorAt, 3);
});

test('журнала нет — пустой хвост с прежним смещением', async () => {
  const dir = await makeDir();
  const repository = new FileWorkOrderRepository(dir);
  const wo = order('wo-1');
  wo.start();
  await repository.save(wo);
  const record = (await new FileWorkOrderStore(dir).load('wo-1'))!;
  const tail = await new FileJournalReader(dir).read(record);
  assert.deepEqual(tail.records, []);
  assert.equal(tail.endOffset, 0);
});

test('сигнал решения: файл ответа, маркер ожидания, забор по журналу', async () => {
  const dir = await makeDir();
  const repository = new FileWorkOrderRepository(dir);
  const wo = order('wo-1');
  wo.start();
  await repository.save(wo);

  const signal = new FileDecisionSignal(dir);
  await signal.submit('wo-1', 1, 'q-1', 'отвечает человек: продолжить');
  const answer = JSON.parse(await readFile(join(runDirPath(dir, 'wo-1', 1), 'decisions/q-1.json'), 'utf8'));
  assert.equal(answer.answer, 'отвечает человек: продолжить');

  assert.equal(await signal.sessionWaiting('wo-1', 1, 'q-1'), false);
  // «Забрал» — строка разрешения вопроса в журнале запуска.
  const journalPath = join(runDirPath(dir, 'wo-1', 1), 'stream.ndjson');
  await writeFile(
    journalPath,
    `${JSON.stringify({ type: 'workflow.run.progress', payload: { runId: 'r', eventType: 'escalation-resolved', payload: { qid: 'q-1', answer: 'отвечает человек: продолжить' } } })}\n`,
  );
  assert.equal(await signal.awaitTaken('wo-1', 1, 'q-1', 1000), true);
  assert.equal(await signal.awaitTaken('wo-1', 1, 'q-other', 10), false);
});

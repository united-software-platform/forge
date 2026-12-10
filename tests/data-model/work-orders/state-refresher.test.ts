// Задача 4.3: дочитывание состояния — запись, журнал со смещения свёртки,
// события к записи; распознавание прерывания: process-exit без итога,
// молчание супервизора дольше 90 с, исход не распознан.

import test from 'node:test';
import assert from 'node:assert/strict';
import { WorkOrder } from '../../../src/data-model/work-orders/domain/work-order.ts';
import type { TranslatedLine } from '../../../src/data-model/work-orders/application/contracts.ts';
import { StateRefresher } from '../../../src/data-model/work-orders/application/state-refresher.ts';
import { FakeClock, MemoryJournal, MemoryWorkOrderFiles } from './fakes.ts';

interface Harness {
  refresher: StateRefresher;
  files: MemoryWorkOrderFiles;
  journal: MemoryJournal;
  clock: FakeClock;
}

function harness(order?: WorkOrder, now = '2026-12-10T12:00:00Z'): Harness {
  const files = new MemoryWorkOrderFiles();
  const journal = new MemoryJournal();
  const clock = new FakeClock(now);
  const refresher = new StateRefresher({ store: files, repository: files, journal, clock });
  if (order !== undefined) {
    files.records.set(order.id, order.toRecord());
  }
  return { refresher, files, journal, clock };
}

function runningOrder(id = 'wo-1'): WorkOrder {
  const order = WorkOrder.create(id, 'Модель заказов', {
    project: '.tmp/model-change',
    package: '',
    database: 'forge_verification',
    index_prefix: 'forge_verification_',
    max_attempts: 3,
    insecure_tls: true,
  });
  order.start();
  return order;
}

function push(journal: MemoryJournal, id: string, run: number, lines: TranslatedLine[]): void {
  journal.lines(id, run).push(...lines);
}

test('дочитывание: события после смещения применяются, смещение сдвигается', async () => {
  const order = runningOrder();
  order.start; // запуск номер 1
  const { refresher, files, journal } = harness(order);
  push(journal, 'wo-1', 1, [
    { event: { type: 'run-launched', runId: 'run-9', sessionId: 'sess-head', stages: ['формирование'] } },
    { event: { type: 'stage-entered', stage: 'формирование' } },
  ]);
  // Первая свёртка уже сохранила обе строки.
  await refresher.refresh('wo-1');
  const folded = files.records.get('wo-1');
  assert.equal(folded?.harnessRunId, 'run-9');
  assert.equal(folded?.foldOffset, 2);

  // Новые строки дочитываются, старые не применяются повторно.
  push(journal, 'wo-1', 1, [{ event: { type: 'stage-reported', attempt: 1, stage: 'формирование', result: 'готово' } }]);
  const { order: fresh } = await refresher.refresh('wo-1');
  assert.equal(fresh?.toRecord().passedStages.length, 1);
  assert.equal(files.records.get('wo-1')?.foldOffset, 3);
});

test('прерывание: process-exit без итога — «прерван», причина «итог не получен»', async () => {
  const order = runningOrder();
  const { refresher, journal } = harness(order);
  push(journal, 'wo-1', 1, [
    { event: { type: 'process-exited', code: 1, signal: null }, supervisorAt: Date.parse('2026-12-10T12:00:10Z') },
  ]);
  const { order: fresh } = await refresher.refresh('wo-1');
  assert.equal(fresh?.state, 'interrupted');
  assert.equal(fresh?.toRecord().outcomeReason, 'итог не получен');
});

test('прерывание: супервизор молчит дольше 90 с — «прерван»', async () => {
  const order = runningOrder();
  const { refresher, journal, clock } = harness(order, '2026-12-10T12:00:00Z');
  push(journal, 'wo-1', 1, [
    { event: { type: 'stage-entered', stage: 'формирование' }, supervisorAt: Date.parse('2026-12-10T12:00:00Z') },
  ]);
  await refresher.refresh('wo-1');

  clock.advance(91_000);
  const { order: fresh } = await refresher.refresh('wo-1');
  assert.equal(fresh?.state, 'interrupted');
  assert.match(fresh?.toRecord().outcomeReason ?? '', /90 с/);
});

test('прерывание: супервизор писал недавно — Наряд идёт', async () => {
  const order = runningOrder();
  const { refresher, journal, clock } = harness(order, '2026-12-10T12:00:00Z');
  push(journal, 'wo-1', 1, [{ supervisorAt: Date.parse('2026-12-10T12:00:30Z') }]);
  clock.advance(89_000);
  const { order: fresh } = await refresher.refresh('wo-1');
  assert.equal(fresh?.state, 'running');
});

test('прерывание: исход не распознан — «прерван», отчёт сохранён', async () => {
  const order = runningOrder();
  const { refresher, journal } = harness(order);
  push(journal, 'wo-1', 1, [
    {
      event: {
        type: 'run-completed',
        outcome: undefined,
        report: { conclusion: 'Непривычное заключение', findings: [], verified: [], notCovered: [] },
      },
    },
  ]);
  const { order: fresh } = await refresher.refresh('wo-1');
  assert.equal(fresh?.state, 'interrupted');
  assert.equal(fresh?.toRecord().outcomeReason, 'исход не распознан');
  assert.equal(fresh?.toRecord().report?.conclusion, 'Непривычное заключение');
});

test('нераспознанные строки считаются и возвращаются числом', async () => {
  const order = runningOrder();
  const { refresher, journal } = harness(order);
  push(journal, 'wo-1', 1, [{ unrecognized: true }, { unrecognized: true }, { event: { type: 'run-logged', message: 'x' } }]);
  const { unrecognizedLines } = await refresher.refresh('wo-1');
  assert.equal(unrecognizedLines, 2);
});

test('Наряда нет — order undefined', async () => {
  const { refresher } = harness();
  const { order } = await refresher.refresh('wo-missing');
  assert.equal(order, undefined);
});

test('конфликт редакций — свёртка повторяется по свежей записи', async () => {
  const order = runningOrder();
  const { refresher, files, journal } = harness(order);
  files.conflictsBeforeSave = 2;
  push(journal, 'wo-1', 1, [{ event: { type: 'run-launched', runId: 'run-9', sessionId: 'sess-head', stages: [] } }]);
  const { order: fresh } = await refresher.refresh('wo-1');
  assert.equal(fresh?.toRecord().harnessRunId, 'run-9');
});

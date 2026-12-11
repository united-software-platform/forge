// Задача 4.3 (work-order-mcp): дочитывание состояния — запись, журнал
// со смещения свёртки, события к записи; распознавание прерывания:
// process-exit без итога, молчание супервизора дольше 90 с, исход
// не распознан. Задача 2.3 (work-order-remote-parity): работающие узлы
// и перечень стоп-знаков переживают свёртку — узел, начатый до смещения,
// остаётся в записи до node-settled; нераспознанные считаются только
// по новым строкам.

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

test('нераспознанные строки считаются и возвращаются числом — только по новым', async () => {
  const order = runningOrder();
  const { refresher, journal } = harness(order);
  push(journal, 'wo-1', 1, [{ unrecognized: true }, { unrecognized: true }, { event: { type: 'run-logged', message: 'x' } }]);
  const first = await refresher.refresh('wo-1');
  assert.equal(first.unrecognizedLines, 2);

  // Повторное дочитывание без новых строк ничего не считает.
  const second = await refresher.refresh('wo-1');
  assert.equal(second.unrecognizedLines, 0);

  push(journal, 'wo-1', 1, [{ unrecognized: true }]);
  const third = await refresher.refresh('wo-1');
  assert.equal(third.unrecognizedLines, 1);
});

test('ход: узел, начатый до свёртки, остаётся в записи до node-settled', async () => {
  const order = runningOrder();
  const { refresher, journal } = harness(order);
  push(journal, 'wo-1', 1, [
    { event: { type: 'node-started', instance: 'ask#1:1', agentName: 'Аналитик', stage: 'формирование' } },
    { event: { type: 'run-logged', message: 'начало' } },
  ]);
  await refresher.refresh('wo-1'); // узел начат до смещения первой свёртки

  // Свёртка без строк узла: узел остаётся, прогресс его обновляет.
  push(journal, 'wo-1', 1, [{ event: { type: 'node-progressed', instance: 'ask#1:1', toolCalls: 3, lastTool: 'Read' } }]);
  let { order: fresh } = await refresher.refresh('wo-1');
  assert.deepEqual(fresh?.toRecord().activity, [
    { instance: 'ask#1:1', agentName: 'Аналитик', stage: 'формирование', toolCalls: 3, lastTool: 'Read' },
  ]);

  // Уход узла — после него перечень пуст.
  push(journal, 'wo-1', 1, [{ event: { type: 'node-settled', instance: 'ask#1:1' } }]);
  ({ order: fresh } = await refresher.refresh('wo-1'));
  assert.deepEqual(fresh?.toRecord().activity, []);
});

test('ход: две свёртки подряд дают те же перечни, что одна', async () => {
  const lines: TranslatedLine[] = [
    { event: { type: 'stage-reported', attempt: 1, stage: 'формирование', result: 'черновик готов' } },
    { event: { type: 'node-started', instance: 'ask#1:1', agentName: 'Аналитик', stage: 'формирование' } },
    { event: { type: 'question-raised', questionId: 'q-1', stopSign: 1, question: 'Черновик готов?', report: 'отчёт стоп-знака' } },
    { event: { type: 'question-resolved', questionId: 'q-1', answer: 'отвечает человек: продолжить' } },
    { event: { type: 'run-logged', message: 'сообщение хода' } },
  ];

  const once = runningOrder('wo-once');
  const onceHarness = harness(once);
  push(onceHarness.journal, 'wo-once', 1, lines);
  const { order: one } = await onceHarness.refresher.refresh('wo-once');

  const twice = runningOrder('wo-twice');
  const twiceHarness = harness(twice);
  push(twiceHarness.journal, 'wo-twice', 1, lines.slice(0, 2));
  await twiceHarness.refresher.refresh('wo-twice');
  push(twiceHarness.journal, 'wo-twice', 1, lines.slice(2));
  const { order: two } = await twiceHarness.refresher.refresh('wo-twice');

  assert.deepEqual(one?.toRecord().activity, two?.toRecord().activity);
  assert.deepEqual(one?.toRecord().stopSigns, two?.toRecord().stopSigns);
  assert.deepEqual(one?.toRecord().log, two?.toRecord().log);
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

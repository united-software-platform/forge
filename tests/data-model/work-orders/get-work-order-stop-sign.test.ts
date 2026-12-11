// Задача 4.2 (work-order-remote-parity): сценарий инструмента стоп-знака —
// без идентификатора вопроса ожидающий стоп-знак, после решения — последний
// текущего запуска; перечни файлов на трёх стоп-знаках по таблице D16;
// файлы прежнего стоп-знака те же после решения и новых снимков; отказы —
// стоп-знаков не было, вопроса нет, снимок не сделан; на остановленном
// Наряде — вопрос, отчёт и файлы без решения.

import test from 'node:test';
import assert from 'node:assert/strict';
import { WorkOrder } from '../../../src/data-model/work-orders/domain/work-order.ts';
import type { StopSignFile } from '../../../src/data-model/work-orders/domain/work-order-repository.ts';
import { GetWorkOrderStopSignUseCase } from '../../../src/data-model/work-orders/application/get-work-order-stop-sign.ts';
import { StateRefresher } from '../../../src/data-model/work-orders/application/state-refresher.ts';
import {
  FakeClock,
  MemoryJournal,
  MemoryWorkOrderFiles,
  StubDecisionSignal,
  StubStopSignFiles,
} from './fakes.ts';

interface Harness {
  readonly useCase: GetWorkOrderStopSignUseCase;
  readonly files: MemoryWorkOrderFiles;
  readonly journal: MemoryJournal;
  readonly stopFiles: StubStopSignFiles;
  readonly signal: StubDecisionSignal;
}

function harness(): Harness {
  const files = new MemoryWorkOrderFiles();
  const journal = new MemoryJournal();
  const clock = new FakeClock('2026-12-11T12:00:00Z');
  const refresher = new StateRefresher({ store: files, repository: files, journal, clock });
  const stopFiles = new StubStopSignFiles();
  const signal = new StubDecisionSignal();
  const useCase = new GetWorkOrderStopSignUseCase({ refresher, files: stopFiles, signal });
  return { useCase, files, journal, stopFiles, signal };
}

function launchArguments() {
  return {
    project: '.tmp/model-change',
    package: '',
    database: 'forge_verification',
    index_prefix: 'forge_verification_',
    max_attempts: 3,
    insecure_tls: true,
  };
}

function snapshotFile(path: string, content: string): StopSignFile {
  return { path, content, sha256: `sha-${path}`, size: content.length };
}

const BUF = snapshotFile('buf.yaml', 'version: v2\n');
const PROTO = snapshotFile('proto/forge/model.proto', 'syntax = "proto3";\n');
const CHANGELOG = snapshotFile('apply-data/changelogs/root-changelog.xml', 'v1\n');
const CHANGELOG_V2 = snapshotFile('apply-data/changelogs/root-changelog.xml', 'v2 — после доработки\n');

/** Наряд после трёх стоп-знаков: 1 и 2 решены, 3 ждёт решения. */
async function orderAfterThreeStopSigns(): Promise<Harness> {
  const box = harness();
  const order = WorkOrder.create('wo-1', 'Модель заказов', launchArguments());
  order.start();
  order.apply({ type: 'stage-reported', attempt: 1, stage: 'формирование', result: 'черновик готов' });
  order.apply({ type: 'question-raised', questionId: 'q-1', stopSign: 1, question: 'Черновик готов?', report: 'Отчёт стоп-знака 1' });
  order.submitDecision({ decider: 'human', action: 'continue' });
  order.apply({ type: 'question-raised', questionId: 'q-2', stopSign: 2, question: 'Накат готов?', report: 'Отчёт стоп-знака 2' });
  order.apply({ type: 'question-resolved', questionId: 'q-2', answer: 'отвечает агент: продолжить' });
  order.apply({ type: 'question-raised', questionId: 'q-3', stopSign: 3, question: 'Согласование?', report: 'Отчёт стоп-знака 3' });
  await box.files.save(order);
  // Снимки по таблице D16: знак 1 — черновик, знаки 2 и 3 — с Данными наката.
  box.stopFiles.snapshots.set('q-1', { draft: [BUF, PROTO], applyData: [] });
  box.stopFiles.snapshots.set('q-2', { draft: [BUF, PROTO], applyData: [CHANGELOG] });
  box.stopFiles.snapshots.set('q-3', { draft: [BUF, PROTO], applyData: [CHANGELOG_V2] });
  return box;
}

test('стоп-знак: без идентификатора вопроса — ожидающий, с решением — последний', async () => {
  const box = await orderAfterThreeStopSigns();
  box.signal.waitingResult = true;

  const awaiting = await box.useCase.execute({ workOrderId: 'wo-1' });
  assert.equal(awaiting.status, 'view');
  if (awaiting.status !== 'view') return;
  assert.equal(awaiting.view.questionId, 'q-3');
  assert.equal(awaiting.view.stopSign, 3);
  assert.equal(awaiting.view.attempt, 1);
  assert.equal(awaiting.view.question, 'Согласование?');
  assert.equal(awaiting.view.report, 'Отчёт стоп-знака 3');
  assert.equal(awaiting.view.sessionWaiting, true);
  assert.equal(awaiting.view.decision, null, 'на ожидающем стоп-знаке решения ещё нет');

  // После решения ожидающего нет — последний стоп-знак текущего запуска.
  box.journal.lines('wo-1', 1).push({
    event: { type: 'question-resolved', questionId: 'q-3', answer: 'отвечает человек: Бизнес: согласен' },
  });
  const resolved = await box.useCase.execute({ workOrderId: 'wo-1' });
  assert.equal(resolved.status, 'view');
  if (resolved.status !== 'view') return;
  assert.equal(resolved.view.questionId, 'q-3', 'последний стоп-знак текущего запуска');
  assert.equal(resolved.view.sessionWaiting, false, 'сеанс больше не ждёт');
});

test('стоп-знак: файлы трёх стоп-знаков по таблице D16', async () => {
  const box = await orderAfterThreeStopSigns();

  const one = await box.useCase.execute({ workOrderId: 'wo-1', questionId: 'q-1' });
  assert.equal(one.status, 'view');
  if (one.status === 'view') {
    assert.deepEqual(one.view.draft, [BUF, PROTO]);
    assert.deepEqual(one.view.applyData, [], 'на стоп-знаке 1 Данных наката нет');
  }

  const two = await box.useCase.execute({ workOrderId: 'wo-1', questionId: 'q-2' });
  assert.equal(two.status, 'view');
  if (two.status === 'view') {
    assert.deepEqual(two.view.draft, [BUF, PROTO]);
    assert.deepEqual(two.view.applyData, [CHANGELOG], 'на стоп-знаке 2 Данные наката');
  }

  const three = await box.useCase.execute({ workOrderId: 'wo-1', questionId: 'q-3' });
  assert.equal(three.status, 'view');
  if (three.status === 'view') {
    assert.deepEqual(three.view.applyData, [CHANGELOG_V2]);
    // Решение q-1 записано, стоп-знаку 1 оно не принадлежит.
    const first = await box.useCase.execute({ workOrderId: 'wo-1', questionId: 'q-1' });
    if (first.status === 'view') {
      assert.notEqual(first.view.decision, null);
      assert.equal(first.view.decision?.questionId, 'q-1');
    }
  }
});

test('стоп-знак: файлы прежнего стоп-знака те же после решения и новых снимков', async () => {
  const box = await orderAfterThreeStopSigns();
  const read = await box.useCase.execute({ workOrderId: 'wo-1', questionId: 'q-1' });
  assert.equal(read.status, 'view');
  if (read.status !== 'view') return;
  assert.deepEqual(read.view.draft, [BUF, PROTO], 'снимок стоп-знака 1 не менялся');
  assert.deepEqual(read.view.applyData, []);
});

test('стоп-знак: отказ — в запуске не было стоп-знаков', async () => {
  const box = harness();
  const order = WorkOrder.create('wo-1', 'Модель заказов', launchArguments());
  order.start();
  await box.files.save(order);
  const read = await box.useCase.execute({ workOrderId: 'wo-1' });
  assert.equal(read.status, 'refused');
  if (read.status === 'refused') assert.match(read.reason, /не было стоп-знаков/);
});

test('стоп-знак: отказ — вопроса нет', async () => {
  const box = await orderAfterThreeStopSigns();
  const read = await box.useCase.execute({ workOrderId: 'wo-1', questionId: 'q-x' });
  assert.equal(read.status, 'refused');
  if (read.status === 'refused') assert.match(read.reason, /q-x/);
});

test('стоп-знак: отказ — снимок не сделан, причина из читателя', async () => {
  const box = await orderAfterThreeStopSigns();
  // Снимка q-3 нет у читателя — отказ с его причиной.
  box.stopFiles.snapshots.delete('q-3');
  const read = await box.useCase.execute({ workOrderId: 'wo-1' });
  assert.equal(read.status, 'refused');
  if (read.status === 'refused') assert.match(read.reason, /не сделан/);
});

test('стоп-знак: на остановленном Наряде — вопрос, отчёт и файлы без решения', async () => {
  const box = await orderAfterThreeStopSigns();
  const stored = box.files.records.get('wo-1');
  assert.ok(stored !== undefined);
  const order = WorkOrder.fromRecord(stored);
  order.requestStop();
  await box.files.save(order);

  const read = await box.useCase.execute({ workOrderId: 'wo-1' });
  assert.equal(read.status, 'view');
  if (read.status !== 'view') return;
  assert.equal(read.view.questionId, 'q-3', 'последний стоп-знак текущего запуска');
  assert.equal(read.view.question, 'Согласование?');
  assert.equal(read.view.report, 'Отчёт стоп-знака 3');
  assert.equal(read.view.sessionWaiting, false);
  assert.equal(read.view.decision, null, 'решения нет — вопрос закрыт остановкой');
  assert.deepEqual(read.view.draft, [BUF, PROTO]);
});

test('стоп-знак: Наряда нет', async () => {
  const box = harness();
  const read = await box.useCase.execute({ workOrderId: 'wo-missing' });
  assert.equal(read.status, 'not-found');
});

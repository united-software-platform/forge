// Задача 4.6: сценарий чтения состояния — состояние, исход и причина,
// текущие этап и попытка, пройденные этапы с результатами, ожидающий
// стоп-знак с отчётом и признаком, ждёт ли сеанс, идентификаторы запуска,
// данные решения, отчёт после завершения.

import test from 'node:test';
import assert from 'node:assert/strict';
import { WorkOrder } from '../../../src/data-model/work-orders/domain/work-order.ts';
import { GetWorkOrderUseCase } from '../../../src/data-model/work-orders/application/get-work-order.ts';
import { StateRefresher } from '../../../src/data-model/work-orders/application/state-refresher.ts';
import { FakeClock, MemoryJournal, MemoryWorkOrderFiles, StubDecisionSignal } from './fakes.ts';

function baseOrder(): WorkOrder {
  return WorkOrder.create('wo-1', 'Модель заказов', {
    project: '.tmp/model-change',
    package: '',
    database: 'forge_verification',
    index_prefix: 'forge_verification_',
    max_attempts: 3,
    insecure_tls: true,
  });
}

interface Harness {
  useCase: GetWorkOrderUseCase;
  signal: StubDecisionSignal;
  journal: MemoryJournal;
  clock: FakeClock;
}

function harness(order: WorkOrder): Harness {
  const files = new MemoryWorkOrderFiles();
  const journal = new MemoryJournal();
  const clock = new FakeClock();
  const refresher = new StateRefresher({ store: files, repository: files, journal, clock });
  const signal = new StubDecisionSignal();
  files.records.set(order.id, order.toRecord());
  const useCase = new GetWorkOrderUseCase({ refresher, signal });
  return { useCase, signal, journal, clock };
}

test('состояние на ходу: этап, попытка, пройденные этапы, идентификаторы', async () => {
  const wo = baseOrder();
  wo.start();
  wo.noteSession('session-1');
  wo.apply({ type: 'run-launched', runId: 'run-9', sessionId: 'sess-head', stages: ['формирование', 'накат'] });
  wo.apply({ type: 'stage-entered', stage: 'формирование' });
  wo.apply({ type: 'stage-reported', attempt: 1, stage: 'формирование', result: 'черновик готов' });
  wo.apply({ type: 'stage-entered', stage: 'накат' });
  const h = harness(wo);
  const output = await h.useCase.execute({ workOrderId: 'wo-1' });
  assert.equal(output.status, 'view');
  if (output.status !== 'view') return;
  const { view } = output;
  assert.equal(view.state, 'running');
  assert.equal(view.stateTitle, 'выполняется');
  assert.equal(view.sessionId, 'session-1');
  assert.equal(view.harnessRunId, 'run-9');
  assert.equal(view.stage, 'накат');
  assert.equal(view.attempt, 1);
  assert.deepEqual(view.passedStages, [{ attempt: 1, stage: 'формирование', result: 'черновик готов' }]);
  assert.deepEqual(view.stageNames, ['формирование', 'накат']);
  assert.equal(view.intent, 'Модель заказов');
  assert.deepEqual(view.arguments.database, 'forge_verification');
});

test('ждёт решения: стоп-знак с вопросом и отчётом, сеанс ждёт ответ', async () => {
  const wo = baseOrder();
  wo.start();
  wo.apply({ type: 'question-raised', questionId: 'q-1', stopSign: 2, question: 'Черновик готов?', report: 'Отчёт стоп-знака' });
  const h = harness(wo);
  h.signal.waitingResult = true;
  const output = await h.useCase.execute({ workOrderId: 'wo-1' });
  assert.equal(output.status, 'view');
  if (output.status !== 'view') return;
  assert.equal(output.view.stateTitle, 'ждёт решения');
  assert.equal(output.view.pendingQuestion?.stopSign, 2);
  assert.equal(output.view.pendingQuestion?.question, 'Черновик готов?');
  assert.equal(output.view.pendingQuestion?.report, 'Отчёт стоп-знака');
  assert.equal(output.view.pendingQuestion?.sessionWaiting, true);
});

test('завершён: исход, причина и отчёт', async () => {
  const wo = baseOrder();
  wo.start();
  wo.apply({
    type: 'run-completed',
    outcome: 'accepted',
    report: { conclusion: 'Изменение модели принято', findings: ['находки'], verified: ['проверено'], notCovered: ['вне'] },
  });
  const h = harness(wo);
  const output = await h.useCase.execute({ workOrderId: 'wo-1' });
  assert.equal(output.status, 'view');
  if (output.status !== 'view') return;
  assert.equal(output.view.stateTitle, 'завершён');
  assert.equal(output.view.outcome, 'accepted');
  assert.equal(output.view.report?.conclusion, 'Изменение модели принято');
  assert.deepEqual(output.view.report?.findings, ['находки']);
});

test('данные решения видны после передачи', async () => {
  const wo = baseOrder();
  wo.start();
  wo.apply({ type: 'question-raised', questionId: 'q-1', stopSign: 1, question: 'Вопрос', report: 'Отчёт' });
  wo.submitDecision({ decider: 'human', action: 'continue' });
  const h = harness(wo);
  const output = await h.useCase.execute({ workOrderId: 'wo-1' });
  assert.equal(output.status, 'view');
  if (output.status !== 'view') return;
  assert.equal(output.view.lastDecision?.answer, 'отвечает человек: продолжить');
  assert.equal(output.view.pendingQuestion, null);
});

test('нераспознанные строки показываются числом', async () => {
  const wo = baseOrder();
  wo.start();
  const h = harness(wo);
  h.journal.lines('wo-1', 1).push({ unrecognized: true }, { unrecognized: true });
  const output = await h.useCase.execute({ workOrderId: 'wo-1' });
  assert.equal(output.status, 'view');
  if (output.status !== 'view') return;
  assert.equal(output.view.unrecognizedLines, 2);
});

test('Наряда нет — not-found', async () => {
  const h = harness(baseOrder());
  const output = await h.useCase.execute({ workOrderId: 'wo-missing' });
  assert.equal(output.status, 'not-found');
  assert.match(output.status === 'not-found' ? output.reason : '', /Наряда нет/);
});

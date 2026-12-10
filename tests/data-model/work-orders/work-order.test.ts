// Задача 3.1: агрегат Наряда — по тесту на каждый переход и инвариант:
// решение только на ожидающем вопросе, «доработать» только с причиной,
// новая редакция Намерения только на стоп-знаке 1, на стоп-знаке 3 только
// человек, повторный запуск только из «создан», «прерван» и «не доведено».

import test from 'node:test';
import assert from 'node:assert/strict';
import { WorkOrder, WorkOrderError } from '../../../src/data-model/work-orders/domain/work-order.ts';
import type { WorkOrderLaunchArguments, WorkOrderOutcome } from '../../../src/data-model/work-orders/domain/work-order.ts';

function launchArguments(): WorkOrderLaunchArguments {
  return {
    project: '.tmp/model-change',
    package: '',
    database: 'forge_verification',
    index_prefix: 'forge_verification_',
    max_attempts: 3,
    insecure_tls: true,
  };
}

function order(): WorkOrder {
  return WorkOrder.create('wo-1', 'Модель заказов', launchArguments());
}

/** Идущий Наряд: запуск и события старта. */
function runningOrder(): WorkOrder {
  const wo = order();
  wo.start();
  wo.noteSession('session-7');
  wo.apply({ type: 'run-launched', runId: 'run-9', sessionId: 'sess-head', stages: ['формирование', 'накат', 'сверка'] });
  wo.apply({ type: 'stage-entered', stage: 'формирование' });
  wo.apply({ type: 'stage-reported', attempt: 1, stage: 'формирование', result: 'черновик готов' });
  return wo;
}

/** Наряд, ждущий решения на стоп-знаке с номером. */
function awaitingOrder(stopSign: 1 | 2 | 3): WorkOrder {
  const wo = runningOrder();
  wo.apply({ type: 'question-raised', questionId: 'q-1', stopSign, question: 'Черновик готов?', report: 'отчёт стоп-знака' });
  return wo;
}

/** Завершённый Наряд с исходом. */
function finishedOrder(outcome: WorkOrderOutcome): WorkOrder {
  const wo = runningOrder();
  wo.apply({
    type: 'run-completed',
    outcome,
    report: { conclusion: `Изменение модели ${outcome}`, findings: [], verified: [], notCovered: [] },
  });
  return wo;
}

test('переход: новый Наряд — «создан», запуск — «выполняется» с новым номером', () => {
  const wo = order();
  assert.equal(wo.state, 'created');
  wo.start();
  assert.equal(wo.state, 'running');
  assert.equal(wo.runNumber, 1);
  wo.noteSession('session-1');
  assert.equal(wo.toRecord().sessionId, 'session-1');
});

test('переход: вопрос стоп-знака — «ждёт решения», ответ события — «выполняется»', () => {
  const wo = awaitingOrder(1);
  assert.equal(wo.state, 'awaiting_decision');
  assert.equal(wo.pendingQuestion?.stopSign, 1);
  wo.apply({ type: 'question-resolved', questionId: 'q-1', answer: 'отвечает человек: продолжить' });
  assert.equal(wo.state, 'running');
  assert.equal(wo.pendingQuestion, null);
});

test('переход: заключение с исходом — «завершён», исход и отчёт записаны', () => {
  const wo = finishedOrder('accepted');
  assert.equal(wo.state, 'finished');
  assert.equal(wo.outcome, 'accepted');
  assert.match(wo.toRecord().report?.conclusion ?? '', /Изменение модели/);
});

test('переход: процесс вышел без итога — «прерван» с причиной «итог не получен»', () => {
  const wo = runningOrder();
  wo.apply({ type: 'process-exited', code: 1, signal: null });
  assert.equal(wo.state, 'interrupted');
  assert.equal(wo.toRecord().outcomeReason, 'итог не получен');
});

test('переход: заключение не распознано — «прерван» с причиной, отчёт сохранён', () => {
  const wo = runningOrder();
  wo.apply({ type: 'run-completed', outcome: undefined, report: { conclusion: 'Что-то новое', findings: [], verified: [], notCovered: [] } });
  assert.equal(wo.state, 'interrupted');
  assert.equal(wo.toRecord().outcomeReason, 'исход не распознан');
  assert.equal(wo.toRecord().report?.conclusion, 'Что-то новое');
});

test('переход: заключение после процесса без итога не перетирает «прерван»', () => {
  const wo = runningOrder();
  wo.apply({ type: 'process-exited', code: 0, signal: null });
  wo.apply({ type: 'run-completed', outcome: 'accepted', report: { conclusion: 'Изменение модели принято', findings: [], verified: [], notCovered: [] } });
  assert.equal(wo.state, 'finished');
  assert.equal(wo.outcome, 'accepted');
});

test('инвариант: решение только на ожидающем вопросе', () => {
  const wo = runningOrder();
  assert.throws(() => wo.submitDecision({ decider: 'human', action: 'continue' }), /не ждёт решения/);
});

test('инвариант: «доработать» только с причиной', () => {
  const wo = awaitingOrder(2);
  assert.throws(() => wo.submitDecision({ decider: 'human', action: 'rework' }), /причину/);
  const answer = wo.submitDecision({ decider: 'human', action: 'rework', reason: 'добавить сущность Платёж' });
  assert.match(answer, /доработать/);
  assert.equal(wo.state, 'running');
});

test('инвариант: новая редакция Намерения только на стоп-знаке 1', () => {
  const wo1 = awaitingOrder(1);
  wo1.submitDecision({ decider: 'human', action: 'rework', reason: 'уточнить', intent: 'Модель заказов и платежей' });
  assert.equal(wo1.intent, 'Модель заказов и платежей');

  const wo2 = awaitingOrder(2);
  assert.throws(
    () => wo2.submitDecision({ decider: 'human', action: 'rework', reason: 'уточнить', intent: 'другое' }),
    /только на стоп-знаке 1/,
  );
});

test('инвариант: на стоп-знаке 3 только человек', () => {
  const wo = awaitingOrder(3);
  assert.throws(() => wo.submitDecision({ decider: 'agent', action: 'continue' }), /решают люди/);
  const answer = wo.submitDecision({ decider: 'human', business: 'согласен', development: 'согласна' });
  assert.match(answer, /Бизнес: согласен/);
});

test('инвариант: повторный запуск только из «создан», «прерван» и «не доведено»', () => {
  const interrupted = runningOrder();
  interrupted.apply({ type: 'process-exited', code: null, signal: 'SIGKILL' });
  interrupted.start();
  assert.equal(interrupted.runNumber, 2);

  const notCompleted = finishedOrder('not_completed');
  notCompleted.start();
  assert.equal(notCompleted.state, 'running');

  const accepted = finishedOrder('accepted');
  assert.throws(() => accepted.start(), /принято/);

  const rejected = finishedOrder('rejected');
  assert.throws(() => rejected.start(), /отклонено/);

  const running = runningOrder();
  assert.throws(() => running.start(), /«выполняется»/);

  const awaiting = awaitingOrder(1);
  assert.throws(() => awaiting.start(), /«ждёт решения»/);
});

test('инвариант: повторный запуск чистит данные запуска', () => {
  const wo = awaitingOrder(1);
  wo.apply({ type: 'process-exited', code: 1, signal: null });
  wo.start();
  const record = wo.toRecord();
  assert.equal(record.stage, null);
  assert.equal(record.attempt, null);
  assert.deepEqual(record.passedStages, []);
  assert.equal(record.pendingQuestion, null);
  assert.equal(record.lastDecision, null);
  assert.equal(record.outcome, null);
  assert.equal(record.report, null);
  assert.equal(record.harnessRunId, null);
  assert.equal(record.sessionId, null);
});

test('инвариант: прервать можно только идущий Наряд', () => {
  const wo = runningOrder();
  wo.markInterrupted('супервизор не писал дольше 90 с');
  assert.equal(wo.state, 'interrupted');
  assert.throws(() => wo.markInterrupted('ещё раз'), /прервать/);
  assert.throws(() => order().markInterrupted('нельзя'), /прервать/);
  assert.throws(() => finishedOrder('accepted').markInterrupted('нельзя'), /прервать/);
});

test('события: этапы и попытки складываются в пройденные этапы', () => {
  const wo = runningOrder();
  wo.apply({ type: 'stage-entered', stage: 'накат' });
  wo.apply({ type: 'stage-reported', attempt: 2, stage: 'накат', result: 'применено' });
  const record = wo.toRecord();
  assert.equal(record.stage, 'накат');
  assert.equal(record.attempt, 2);
  assert.deepEqual(record.passedStages, [
    { attempt: 1, stage: 'формирование', result: 'черновик готов' },
    { attempt: 2, stage: 'накат', result: 'применено' },
  ]);
  assert.deepEqual(record.stageNames, ['формирование', 'накат', 'сверка']);
  assert.equal(record.harnessRunId, 'run-9');
});

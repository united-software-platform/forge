// Задача 3.1 (work-order-mcp): агрегат Наряда — по тесту на каждый переход
// и инвариант: решение только на ожидающем вопросе, «доработать» только
// с причиной, новая редакция Намерения только на стоп-знаке 1, на стоп-знаке
// 3 только человек, повторный запуск только из «создан», «прерван»
// и «не доведено». Задачи 1.1–1.2 (work-order-remote-parity): ход запуска —
// журнал сообщений, работающие узлы, находки и перечень стоп-знаков;
// остановка вызвавшим — признак, закрытый вопрос и причина прерывания.

import test from 'node:test';
import assert from 'node:assert/strict';
import { WorkOrder, WorkOrderError } from '../../../src/data-model/work-orders/domain/work-order.ts';
import type {
  WorkOrderLaunchArguments,
  WorkOrderOutcome,
  WorkOrderRecord,
} from '../../../src/data-model/work-orders/domain/work-order.ts';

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

test('ход: сообщение складывается в журнал состояния', () => {
  const wo = runningOrder();
  wo.apply({ type: 'run-logged', message: 'Попытка 1: формирование черновика' });
  wo.apply({ type: 'run-logged', message: 'Черновик собран' });
  assert.deepEqual(wo.toRecord().log, ['Попытка 1: формирование черновика', 'Черновик собран']);
});

test('ход: 201-е сообщение вытесняет первое — хранятся 200 последних', () => {
  const wo = runningOrder();
  for (let i = 1; i <= 201; i += 1) {
    wo.apply({ type: 'run-logged', message: `сообщение ${i}` });
  }
  const log = wo.toRecord().log;
  assert.equal(log.length, 200);
  assert.equal(log[0], 'сообщение 2');
  assert.equal(log[199], 'сообщение 201');
});

test('ход: узел появляется в перечне, обновляется и уходит по node-settled', () => {
  const wo = runningOrder();
  wo.apply({ type: 'node-started', instance: 'n-1', agentName: 'Аналитик', stage: 'формирование' });
  // узел остаётся в перечне до node-settled — прогресс его обновляет.
  wo.apply({ type: 'node-progressed', instance: 'n-1', toolCalls: 5, lastTool: 'Read' });
  assert.deepEqual(wo.toRecord().activity, [
    { instance: 'n-1', agentName: 'Аналитик', stage: 'формирование', toolCalls: 5, lastTool: 'Read' },
  ]);
  // прогресс чужого узла не падает и ничего не добавляет.
  wo.apply({ type: 'node-progressed', instance: 'n-x', toolCalls: 1, lastTool: null });
  assert.equal(wo.toRecord().activity.length, 1);
  wo.apply({ type: 'node-settled', instance: 'n-1' });
  assert.deepEqual(wo.toRecord().activity, []);
});

test('ход: находка складывается в перечень', () => {
  const wo = runningOrder();
  wo.apply({ type: 'finding-reported', finding: 'PostgreSQL: расхождение — колонки status нет' });
  assert.deepEqual(wo.toRecord().findings, ['PostgreSQL: расхождение — колонки status нет']);
});

test('ход: стоп-знак попадает в перечень, решение отмечается командой и событием', () => {
  const wo = runningOrder();
  wo.apply({ type: 'question-raised', questionId: 'q-1', stopSign: 1, question: 'Черновик готов?', report: 'отчёт стоп-знака' });
  assert.deepEqual(wo.toRecord().stopSigns, [
    { questionId: 'q-1', stopSign: 1, attempt: 1, question: 'Черновик готов?', report: 'отчёт стоп-знака', decided: false },
  ]);
  wo.submitDecision({ decider: 'human', action: 'continue' });
  assert.equal(wo.toRecord().stopSigns[0]?.decided, true);

  wo.apply({ type: 'question-raised', questionId: 'q-2', stopSign: 2, question: 'Накат готов?', report: 'отчёт' });
  wo.apply({ type: 'question-resolved', questionId: 'q-2', answer: 'отвечает агент: продолжить' });
  assert.equal(wo.toRecord().stopSigns[1]?.decided, true);
});

test('запись прежнего вида читается — новые поля получают пустые значения', () => {
  const legacy = {
    id: 'wo-2',
    revision: 0,
    intent: 'Модель заказов',
    arguments: launchArguments(),
    state: 'running',
    runNumber: 1,
    sessionId: null,
    harnessSessionId: null,
    harnessRunId: null,
    stageNames: [],
    stage: null,
    attempt: null,
    passedStages: [],
    pendingQuestion: null,
    lastDecision: null,
    outcome: null,
    outcomeReason: null,
    report: null,
    foldOffset: 0,
    lastSupervisorAt: null,
  } as unknown as WorkOrderRecord;
  const wo = WorkOrder.fromRecord(legacy);
  const record = wo.toRecord();
  assert.deepEqual(record.log, []);
  assert.deepEqual(record.activity, []);
  assert.deepEqual(record.findings, []);
  assert.deepEqual(record.stopSigns, []);
  assert.equal(record.stopRequested, false);
  wo.apply({ type: 'run-logged', message: 'ход поверх старой записи' });
  assert.deepEqual(wo.toRecord().log, ['ход поверх старой записи']);
});

test('повторный запуск чистит поля хода запуска', () => {
  const wo = runningOrder();
  wo.apply({ type: 'run-logged', message: 'сообщение хода' });
  wo.apply({ type: 'node-started', instance: 'n-1', agentName: 'Аналитик', stage: 'формирование' });
  wo.apply({ type: 'finding-reported', finding: 'находка' });
  wo.apply({ type: 'question-raised', questionId: 'q-1', stopSign: 1, question: 'вопрос', report: 'отчёт' });
  wo.apply({ type: 'process-exited', code: 1, signal: null });
  wo.start();
  const record = wo.toRecord();
  assert.deepEqual(record.log, []);
  assert.deepEqual(record.activity, []);
  assert.deepEqual(record.findings, []);
  assert.deepEqual(record.stopSigns, []);
  assert.equal(record.stopRequested, false);
});

test('остановка: запрос принимается для выполняющегося и ожидающего Наряда, остальным отказ', () => {
  const wo = runningOrder();
  wo.requestStop();
  assert.equal(wo.toRecord().stopRequested, true);

  const awaiting = awaitingOrder(1);
  awaiting.requestStop();
  assert.equal(awaiting.toRecord().stopRequested, true);

  assert.throws(() => order().requestStop(), /остановить/);
  assert.throws(() => finishedOrder('accepted').requestStop(), /остановить/);
  const interrupted = runningOrder();
  interrupted.apply({ type: 'process-exited', code: 1, signal: null });
  assert.throws(() => interrupted.requestStop(), /остановить/);
});

test('остановка: запрос закрывает ожидающий вопрос — решение не принято', () => {
  const wo = awaitingOrder(1);
  wo.requestStop();
  assert.equal(wo.pendingQuestion, null);
  assert.throws(() => wo.submitDecision({ decider: 'human', action: 'continue' }), /остановлен вызвавшим/);
});

test('остановка: выход с признаком даёт «прерван» с причиной, повторный запуск допустим', () => {
  const wo = runningOrder();
  wo.requestStop();
  wo.apply({ type: 'process-exited', code: null, signal: 'SIGKILL', stopped: true });
  assert.equal(wo.state, 'interrupted');
  assert.equal(wo.toRecord().outcomeReason, 'остановлен вызвавшим');
  wo.start();
  assert.equal(wo.state, 'running');
  assert.equal(wo.toRecord().stopRequested, false);
  assert.equal(wo.toRecord().outcomeReason, null);
});

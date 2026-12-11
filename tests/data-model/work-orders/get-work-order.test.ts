// Задача 4.6 (work-order-mcp): сценарий чтения состояния — состояние, исход
// и причина, текущие этап и попытка, пройденные этапы с результатами,
// ожидающий стоп-знак с отчётом и признаком, ждёт ли сеанс, идентификаторы
// запуска, данные решения, отчёт после завершения. Задача 4.4
// (work-order-remote-parity): ход запуска — сообщения, работающие узлы,
// находки и перечень стоп-знаков; на ходу, после решения и после
// завершения; перечень стоп-знаков нового запуска не содержит прежних.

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

test('ход на ходу: сообщения, работающие узлы, находки и стоп-знаки', async () => {
  const wo = baseOrder();
  wo.start();
  wo.apply({ type: 'stage-reported', attempt: 1, stage: 'формирование', result: 'черновик готов' });
  wo.apply({ type: 'run-logged', message: 'Попытка 1: формирование' });
  wo.apply({ type: 'node-started', instance: 'ask#1:1', agentName: 'Аналитик', stage: 'формирование' });
  wo.apply({ type: 'node-progressed', instance: 'ask#1:1', toolCalls: 4, lastTool: 'Read' });
  wo.apply({ type: 'finding-reported', finding: 'Сверка 3, postgresql, попытка 1: расхождение' });
  wo.apply({ type: 'question-raised', questionId: 'q-1', stopSign: 1, question: 'Черновик готов?', report: 'отчёт' });
  const h = harness(wo);
  const output = await h.useCase.execute({ workOrderId: 'wo-1' });
  assert.equal(output.status, 'view');
  if (output.status !== 'view') return;
  const { view } = output;
  assert.deepEqual(view.log, ['Попытка 1: формирование']);
  assert.deepEqual(view.activity, [
    { instance: 'ask#1:1', agentName: 'Аналитик', stage: 'формирование', toolCalls: 4, lastTool: 'Read' },
  ]);
  assert.deepEqual(view.findings, ['Сверка 3, postgresql, попытка 1: расхождение']);
  assert.deepEqual(view.stopSigns, [
    { questionId: 'q-1', stopSign: 1, attempt: 1, decided: false },
  ]);
});

test('ход после решения: сообщение хода накапливается, стоп-знак решён', async () => {
  const wo = baseOrder();
  wo.start();
  wo.apply({ type: 'stage-reported', attempt: 1, stage: 'формирование', result: 'черновик готов' });
  wo.apply({ type: 'run-logged', message: 'первое' });
  wo.apply({ type: 'question-raised', questionId: 'q-1', stopSign: 1, question: 'Вопрос', report: 'Отчёт' });
  wo.submitDecision({ decider: 'human', action: 'continue' });
  wo.apply({ type: 'run-logged', message: 'второе' });
  wo.apply({ type: 'node-settled', instance: 'ask#1:1' });
  const h = harness(wo);
  const output = await h.useCase.execute({ workOrderId: 'wo-1' });
  assert.equal(output.status, 'view');
  if (output.status !== 'view') return;
  const { view } = output;
  assert.deepEqual(view.log, ['первое', 'второе']);
  assert.deepEqual(view.activity, [], 'узел ушёл по node-settled');
  assert.deepEqual(view.stopSigns, [{ questionId: 'q-1', stopSign: 1, attempt: 1, decided: true }]);
});

test('ход после завершения: сообщения и стоп-знаки остаются, узлов нет', async () => {
  const wo = baseOrder();
  wo.start();
  wo.apply({ type: 'stage-reported', attempt: 1, stage: 'формирование', result: 'черновик готов' });
  wo.apply({ type: 'run-logged', message: 'ход завершён' });
  wo.apply({ type: 'node-started', instance: 'ask#1:1', agentName: 'Аналитик', stage: 'сверка' });
  wo.apply({ type: 'question-raised', questionId: 'q-3', stopSign: 3, question: 'Согласование?', report: 'отчёт' });
  wo.submitDecision({ decider: 'human', business: 'согласен', development: 'согласна' });
  wo.apply({ type: 'node-settled', instance: 'ask#1:1' });
  wo.apply({
    type: 'run-completed',
    outcome: 'accepted',
    report: { conclusion: 'Изменение модели принято', findings: [], verified: [], notCovered: [] },
  });
  const h = harness(wo);
  const output = await h.useCase.execute({ workOrderId: 'wo-1' });
  assert.equal(output.status, 'view');
  if (output.status !== 'view') return;
  const { view } = output;
  assert.equal(view.state, 'finished');
  assert.deepEqual(view.log, ['ход завершён']);
  assert.deepEqual(view.activity, []);
  assert.equal(view.stopSigns.length, 1);
  assert.equal(view.stopSigns[0]?.decided, true);
});

test('ход повторного запуска: перечень стоп-знаков не содержит прежних', async () => {
  const wo = baseOrder();
  wo.start();
  wo.apply({ type: 'stage-reported', attempt: 1, stage: 'формирование', result: 'черновик готов' });
  wo.apply({ type: 'question-raised', questionId: 'q-1', stopSign: 1, question: 'Вопрос', report: 'Отчёт' });
  wo.submitDecision({ decider: 'human', action: 'continue' });
  wo.apply({ type: 'process-exited', code: 1, signal: null });
  wo.start(); // повторный запуск
  wo.apply({ type: 'stage-reported', attempt: 1, stage: 'формирование', result: 'черновик готов заново' });
  wo.apply({ type: 'question-raised', questionId: 'q-9', stopSign: 1, question: 'Новый вопрос', report: 'Новый отчёт' });
  const h = harness(wo);
  const output = await h.useCase.execute({ workOrderId: 'wo-1' });
  assert.equal(output.status, 'view');
  if (output.status !== 'view') return;
  assert.deepEqual(output.view.stopSigns, [
    { questionId: 'q-9', stopSign: 1, attempt: 1, decided: false },
  ]);
  assert.deepEqual(output.view.log, [], 'сообщения прежнего запуска не остаются');
});

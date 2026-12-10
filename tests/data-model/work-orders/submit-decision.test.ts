// Задача 4.5: сценарий решения — только для Наряда, который ждёт решения,
// и только его вопроса; проверка по номеру стоп-знака; запись решения и
// сигнал; ответ ждёт, что процесс забрал решение, иначе «не забрано».

import test from 'node:test';
import assert from 'node:assert/strict';
import { WorkOrder } from '../../../src/data-model/work-orders/domain/work-order.ts';
import type { WorkOrderDecision } from '../../../src/data-model/work-orders/domain/work-order.ts';
import { SubmitDecisionUseCase } from '../../../src/data-model/work-orders/application/submit-decision.ts';
import { StateRefresher } from '../../../src/data-model/work-orders/application/state-refresher.ts';
import { FakeClock, MemoryJournal, MemoryWorkOrderFiles, StubDecisionSignal } from './fakes.ts';

function awaitingOrder(stopSign: 1 | 2 | 3): WorkOrder {
  const wo = WorkOrder.create('wo-1', 'Модель заказов', {
    project: '.tmp/model-change',
    package: '',
    database: 'forge_verification',
    index_prefix: 'forge_verification_',
    max_attempts: 3,
    insecure_tls: true,
  });
  wo.start();
  wo.noteSession('session-1');
  wo.apply({ type: 'question-raised', questionId: 'q-1', stopSign, question: 'Вопрос', report: 'Отчёт' });
  return wo;
}

interface Harness {
  useCase: SubmitDecisionUseCase;
  files: MemoryWorkOrderFiles;
  signal: StubDecisionSignal;
}

function harness(order: WorkOrder): Harness {
  const files = new MemoryWorkOrderFiles();
  const journal = new MemoryJournal();
  const clock = new FakeClock();
  const refresher = new StateRefresher({ store: files, repository: files, journal, clock });
  const signal = new StubDecisionSignal();
  files.records.set(order.id, order.toRecord());
  const useCase = new SubmitDecisionUseCase({
    repository: files,
    refresher,
    signal,
    takenTimeoutMs: 10,
  });
  return { useCase, files, signal };
}

test('продолжить на стоп-знаке 1 — ответ дословно, сигнал записан', async () => {
  const h = harness(awaitingOrder(1));
  const output = await h.useCase.execute({ workOrderId: 'wo-1', decision: { decider: 'human', action: 'continue' } });
  assert.equal(output.status, 'submitted');
  if (output.status !== 'submitted') return;
  assert.equal(output.answer, 'отвечает человек: продолжить');
  assert.equal(output.taken, true);
  assert.deepEqual(h.signal.submitted, [
    { workOrderId: 'wo-1', runNumber: 1, questionId: 'q-1', answer: 'отвечает человек: продолжить' },
  ]);
  assert.equal(h.files.records.get('wo-1')?.state, 'running');
});

test('доработать без причины — отказ; с причиной — ответ с причиной', async () => {
  const withoutReason = harness(awaitingOrder(2));
  const refused = await withoutReason.useCase.execute({ workOrderId: 'wo-1', decision: { decider: 'human', action: 'rework' } });
  assert.equal(refused.status, 'refused');
  assert.match(refused.status === 'refused' ? refused.reason : '', /причину/);

  const withReason = harness(awaitingOrder(2));
  const output = await withReason.useCase.execute({
    workOrderId: 'wo-1',
    decision: { decider: 'human', action: 'rework', reason: 'добавить сущность Платёж' },
  });
  assert.equal(output.status, 'submitted');
  assert.equal(
    output.status === 'submitted' ? output.answer : '',
    'отвечает человек: доработать. Что изменить: добавить сущность Платёж',
  );
});

test('прекратить — ответ дословно', async () => {
  const h = harness(awaitingOrder(1));
  const output = await h.useCase.execute({ workOrderId: 'wo-1', decision: { decider: 'agent', action: 'stop' } });
  assert.equal(output.status === 'submitted' ? output.answer : '', 'отвечает агент: прекратить');
});

test('новая редакция Намерения на стоп-знаке 1 принята, на стоп-знаке 2 отклонена', async () => {
  const first = harness(awaitingOrder(1));
  const accepted = await first.useCase.execute({
    workOrderId: 'wo-1',
    decision: { decider: 'human', action: 'rework', reason: 'уточнить', intent: 'Модель заказов и платежей' },
  });
  assert.equal(accepted.status, 'submitted');
  assert.match(accepted.status === 'submitted' ? accepted.answer : '', /Намерение в новой редакции/);
  assert.equal(first.files.records.get('wo-1')?.intent, 'Модель заказов и платежей');

  const second = harness(awaitingOrder(2));
  const refused = await second.useCase.execute({
    workOrderId: 'wo-1',
    decision: { decider: 'human', action: 'rework', reason: 'уточнить', intent: 'другое' },
  });
  assert.equal(refused.status, 'refused');
  assert.match(refused.status === 'refused' ? refused.reason : '', /только на стоп-знаке 1/);
});

test('LLM-агент на стоп-знаке 3 отклонён; человек с одной стороной — «решения нет»', async () => {
  const agent = harness(awaitingOrder(3));
  const refused = await agent.useCase.execute({ workOrderId: 'wo-1', decision: { decider: 'agent', business: 'x' } });
  assert.equal(refused.status, 'refused');
  assert.match(refused.status === 'refused' ? refused.reason : '', /решают люди/);

  const human = harness(awaitingOrder(3));
  const output = await human.useCase.execute({ workOrderId: 'wo-1', decision: { decider: 'human', business: 'Бизнес согласен' } });
  assert.equal(
    output.status === 'submitted' ? output.answer : '',
    'отвечает человек:\nБизнес: Бизнес согласен\nРазработка: решения нет',
  );
});

test('без ожидающего вопроса — отказ', async () => {
  const running = WorkOrder.create('wo-1', 'Намерение', {
    project: '.tmp/model-change',
    package: '',
    database: 'forge_verification',
    index_prefix: 'forge_verification_',
    max_attempts: 3,
    insecure_tls: true,
  });
  running.start();
  const h = harness(running);
  const output = await h.useCase.execute({ workOrderId: 'wo-1', decision: { decider: 'human', action: 'continue' } });
  assert.equal(output.status, 'refused');
  assert.match(output.status === 'refused' ? output.reason : '', /не ждёт решения/);
  assert.equal(h.signal.submitted.length, 0);
});

test('процесс не забрал решение — признак «не забрано»', async () => {
  const h = harness(awaitingOrder(1));
  h.signal.takenResult = false;
  const output = await h.useCase.execute({ workOrderId: 'wo-1', decision: { decider: 'human', action: 'continue' } });
  assert.equal(output.status, 'submitted');
  assert.equal(output.status === 'submitted' ? output.taken : null, false);
});

test('Наряда нет — отказ', async () => {
  const h = harness(awaitingOrder(1));
  const output = await h.useCase.execute({ workOrderId: 'wo-missing', decision: { decider: 'human' } });
  assert.equal(output.status, 'refused');
});

test('решение записано в запись Наряда', async () => {
  const h = harness(awaitingOrder(2));
  await h.useCase.execute({ workOrderId: 'wo-1', decision: { decider: 'human', action: 'continue' } });
  const record = h.files.records.get('wo-1');
  assert.equal(record?.lastDecision?.questionId, 'q-1');
  assert.equal(record?.lastDecision?.answer, 'отвечает человек: продолжить');
});

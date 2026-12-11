// Задача 4.3 (work-order-remote-parity): сценарий остановки — выполняющийся
// и ожидающий Наряд остановлены: признак в записи, сигнал запуску,
// «прерван» с причиной «остановлен вызвавшим»; завершённый, прерванный
// и созданный — отказ с причиной из Домена; сеанс не вышел за предел —
// stopping; молчащий супервизор — следующий чтением запуск распознаётся
// прерванным.

import test from 'node:test';
import assert from 'node:assert/strict';
import { WorkOrder } from '../../../src/data-model/work-orders/domain/work-order.ts';
import { CancelWorkOrderUseCase } from '../../../src/data-model/work-orders/application/cancel-work-order.ts';
import { StateRefresher } from '../../../src/data-model/work-orders/application/state-refresher.ts';
import { FakeClock, MemoryJournal, MemoryWorkOrderFiles, StubStopSignal } from './fakes.ts';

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

/** Сигнал, при ожидании выхода дописывающий в журнал запись process-exit
 *  с признаком остановки — как супервизор после SIGKILL. */
class ExitOnAwait extends StubStopSignal {
  private readonly journal: MemoryJournal;
  private readonly workOrderId: string;
  private readonly runNumber: number;

  constructor(journal: MemoryJournal, workOrderId: string, runNumber: number) {
    super();
    this.journal = journal;
    this.workOrderId = workOrderId;
    this.runNumber = runNumber;
    this.exitedResult = true;
  }

  override async awaitExited(): Promise<boolean> {
    this.journal.lines(this.workOrderId, this.runNumber).push({
      event: { type: 'process-exited', code: null, signal: 'SIGKILL', stopped: true },
      supervisorAt: Date.parse('2026-12-11T12:00:05Z'),
    });
    return true;
  }
}

interface Harness {
  readonly useCase: CancelWorkOrderUseCase;
  readonly files: MemoryWorkOrderFiles;
  readonly journal: MemoryJournal;
  readonly clock: FakeClock;
  readonly refresher: StateRefresher;
  signal: StubStopSignal;
}

function harness(signal: StubStopSignal = new StubStopSignal()): Harness {
  const files = new MemoryWorkOrderFiles();
  const journal = new MemoryJournal();
  const clock = new FakeClock('2026-12-11T12:00:00Z');
  const refresher = new StateRefresher({ store: files, repository: files, journal, clock });
  const useCase = new CancelWorkOrderUseCase({ refresher, repository: files, signal, exitTimeoutMs: 50 });
  return { useCase, files, journal, clock, refresher, signal };
}

function runningOrder(): WorkOrder {
  const order = WorkOrder.create('wo-1', 'Модель заказов', launchArguments());
  order.start();
  return order;
}

function awaitingOrder(): WorkOrder {
  const order = runningOrder();
  order.apply({ type: 'question-raised', questionId: 'q-1', stopSign: 1, question: 'Черновик готов?', report: 'отчёт' });
  return order;
}

test('остановка: выполняющийся Наряд остановлен — сигнал подан, «остановлен вызвавшим»', async () => {
  const box = harness();
  await box.files.save(runningOrder());

  // Выход сеанса происходит при ожидании — как после SIGKILL.
  const exitSignal = new ExitOnAwait(box.journal, 'wo-1', 1);
  const useCase = new CancelWorkOrderUseCase({
    refresher: box.refresher,
    repository: box.files,
    signal: exitSignal,
    exitTimeoutMs: 50,
  });
  const output = await useCase.execute({ workOrderId: 'wo-1' });
  assert.equal(output.status, 'stopped');
  if (output.status !== 'stopped') return;
  assert.equal(output.state, 'interrupted');
  assert.equal(output.stateTitle, 'прерван');
  assert.equal(output.reason, 'остановлен вызвавшим');

  assert.deepEqual(exitSignal.requested, [{ workOrderId: 'wo-1', runNumber: 1 }]);
  // Признак остановки в записи — решение на закрытый вопрос не принято.
  const record = box.files.records.get('wo-1');
  assert.equal(record?.stopRequested, true);
  const stored = WorkOrder.fromRecord(record ?? undefined as never);
  assert.throws(() => stored.submitDecision({ decider: 'human', action: 'continue' }), /остановлен вызвавшим/);
});

test('остановка: ожидающий Наряд остановлен — вопрос закрыт для решений', async () => {
  const box = harness();
  await box.files.save(awaitingOrder());

  const exitSignal = new ExitOnAwait(box.journal, 'wo-1', 1);
  const useCase = new CancelWorkOrderUseCase({
    refresher: box.refresher,
    repository: box.files,
    signal: exitSignal,
    exitTimeoutMs: 50,
  });
  const output = await useCase.execute({ workOrderId: 'wo-1' });
  assert.equal(output.status, 'stopped');
  if (output.status !== 'stopped') return;
  assert.equal(output.state, 'interrupted');
  assert.equal(output.reason, 'остановлен вызвавшим');

  const record = box.files.records.get('wo-1');
  assert.equal(record?.pendingQuestion, null, 'ожидающий вопрос закрыт');
  assert.equal(record?.stopRequested, true);
});

test('остановка: завершённый, прерванный и созданный — отказ с причиной из Домена', async () => {
  const box = harness();

  const finished = WorkOrder.create('wo-1', 'Модель заказов', launchArguments());
  finished.start();
  finished.apply({
    type: 'run-completed',
    outcome: 'accepted',
    report: { conclusion: 'Изменение модели принято', findings: [], verified: [], notCovered: [] },
  });
  await box.files.save(finished);
  const finishedOutput = await box.useCase.execute({ workOrderId: 'wo-1' });
  assert.equal(finishedOutput.status, 'refused');
  if (finishedOutput.status === 'refused') assert.match(finishedOutput.reason, /остановить можно/);

  const interrupted = WorkOrder.create('wo-2', 'Модель заказов', launchArguments());
  interrupted.start();
  interrupted.apply({ type: 'process-exited', code: 1, signal: null });
  await box.files.save(interrupted);
  const interruptedOutput = await box.useCase.execute({ workOrderId: 'wo-2' });
  assert.equal(interruptedOutput.status, 'refused');
  if (interruptedOutput.status === 'refused') assert.match(interruptedOutput.reason, /«прерван»/);

  await box.files.save(WorkOrder.create('wo-3', 'Модель заказов', launchArguments()));
  const createdOutput = await box.useCase.execute({ workOrderId: 'wo-3' });
  assert.equal(createdOutput.status, 'refused');
  if (createdOutput.status === 'refused') assert.match(createdOutput.reason, /«создан»/);

  assert.deepEqual(box.signal.requested, [], 'сигнал ни разу не подавался');
});

test('остановка: сеанс не вышел за предел — stopping, состояние читается', async () => {
  const box = harness();
  await box.files.save(runningOrder());

  const output = await box.useCase.execute({ workOrderId: 'wo-1' });
  assert.equal(output.status, 'stopping');
  if (output.status === 'stopping') {
    assert.equal(output.state, 'running');
    assert.equal(output.stateTitle, 'выполняется');
  }
  assert.deepEqual(box.signal.requested, [{ workOrderId: 'wo-1', runNumber: 1 }]);
  assert.equal(box.files.records.get('wo-1')?.stopRequested, true);
});

test('остановка: молчащий супервизор — следующим чтением распознан прерванным', async () => {
  const box = harness();
  await box.files.save(runningOrder());
  box.journal.lines('wo-1', 1).push({ supervisorAt: Date.parse('2026-12-11T12:00:00Z') });

  const output = await box.useCase.execute({ workOrderId: 'wo-1' });
  assert.equal(output.status, 'stopping');

  box.clock.advance(91_000);
  const { order } = await box.refresher.refresh('wo-1');
  assert.equal(order?.state, 'interrupted');
  assert.match(order?.toRecord().outcomeReason ?? '', /90 с/);
});

test('остановка: Наряда нет', async () => {
  const box = harness();
  const output = await box.useCase.execute({ workOrderId: 'wo-missing' });
  assert.equal(output.status, 'not-found');
});

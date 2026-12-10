// Задача 4.4: сценарий запуска — отказ, пока другой Наряд выполняется или
// ждёт решения (отказ называет его), умерший запуск переводится в «прерван»,
// новый номер запуска, ожидание идентификатора запуска до предела,
// мгновенная ошибка, если сеанс вышел раньше.

import test from 'node:test';
import assert from 'node:assert/strict';
import { WorkOrder } from '../../../src/data-model/work-orders/domain/work-order.ts';
import { StartWorkOrderUseCase } from '../../../src/data-model/work-orders/application/start-work-order.ts';
import { StateRefresher } from '../../../src/data-model/work-orders/application/state-refresher.ts';
import { FakeClock, MemoryJournal, MemoryWorkOrderFiles, StubLauncher } from './fakes.ts';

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

interface Harness {
  useCase: StartWorkOrderUseCase;
  files: MemoryWorkOrderFiles;
  journal: MemoryJournal;
  launcher: StubLauncher;
  clock: FakeClock;
}

function harness(prepare?: (h: Harness) => void): Harness {
  const files = new MemoryWorkOrderFiles();
  const journal = new MemoryJournal();
  const clock = new FakeClock();
  const refresher = new StateRefresher({ store: files, repository: files, journal, clock });
  const launcher = new StubLauncher();
  const useCase = new StartWorkOrderUseCase({
    store: files,
    repository: files,
    refresher,
    launcher,
    runIdTimeoutMs: 200,
    pollIntervalMs: 5,
  });
  const h: Harness = { useCase, files, journal, launcher, clock };
  prepare?.(h);
  return h;
}

/** Живой выполняющийся Наряд: запись в состоянии running с недавним
 *  подтверждением супервизора. */
function liveRunning(h: Harness, id: string): void {
  const wo = order(id);
  wo.start();
  wo.noteSession('session-x');
  wo.advanceFold(0, h.clock.now().getTime() - 1000);
  h.files.records.set(id, wo.toRecord());
}

test('запуск созданного Наряда: супервизор запущен, идентификаторы вернулись', async () => {
  const h = harness(({ files }) => files.records.set('wo-1', order('wo-1').toRecord()));
  // Журнал пуст: идентификатор запуска не придёт — вернётся пустой после предела.
  const output = await h.useCase.execute({ workOrderId: 'wo-1' });
  assert.equal(output.status, 'started');
  if (output.status !== 'started') return;
  assert.equal(output.sessionId, 'session-1');
  assert.equal(output.harnessRunId, null);
  assert.equal(h.launcher.launched.length, 1);
  assert.equal(h.files.records.get('wo-1')?.runNumber, 1);
  assert.equal(h.files.records.get('wo-1')?.sessionId, 'session-1');
});

test('запуск: строка run-launched в журнале — идентификатор запуска вернулся', async () => {
  const h = harness(({ files }) => files.records.set('wo-1', order('wo-1').toRecord()));
  const launchPromise = h.useCase.execute({ workOrderId: 'wo-1' });
  setTimeout(() => {
    h.journal.lines('wo-1', 1).push({ event: { type: 'run-launched', runId: 'run-42', sessionId: 'sess-head', stages: [] } });
  }, 10);
  const output = await launchPromise;
  assert.equal(output.status, 'started');
  if (output.status !== 'started') return;
  assert.equal(output.harnessRunId, 'run-42');
});

test('запуск: сеанс вышел до запуска процесса — мгновенная ошибка', async () => {
  const h = harness(({ files }) => files.records.set('wo-1', order('wo-1').toRecord()));
  const launchPromise = h.useCase.execute({ workOrderId: 'wo-1' });
  setTimeout(() => {
    h.journal.lines('wo-1', 1).push({ event: { type: 'process-exited', code: 1, signal: null } });
  }, 5);
  const output = await launchPromise;
  assert.equal(output.status, 'refused');
  if (output.status !== 'refused') return;
  assert.match(output.reason, /сеанс вышел/);
});

test('отказ: другой Наряд выполняется — отказ называет его', async () => {
  const h = harness((h) => {
    liveRunning(h, 'wo-busy');
    h.files.records.set('wo-2', order('wo-2').toRecord());
  });
  const output = await h.useCase.execute({ workOrderId: 'wo-2' });
  assert.equal(output.status, 'refused');
  if (output.status !== 'refused') return;
  assert.match(output.reason, /wo-busy/);
  assert.equal(h.launcher.launched.length, 0);
});

test('отказ: другой Наряд ждёт решения — отказ называет его', async () => {
  const h = harness(({ files, clock, journal }) => {
    const busy = order('wo-waiting');
    busy.start();
    busy.noteSession('session-x');
    busy.apply({ type: 'question-raised', questionId: 'q-1', stopSign: 1, question: 'Вопрос', report: 'Отчёт' });
    busy.advanceFold(0, clock.now().getTime() - 1000);
    files.records.set('wo-waiting', busy.toRecord());
    journal.lines('wo-waiting', 1).push({ supervisorAt: clock.now().getTime() - 1000 });
    files.records.set('wo-2', order('wo-2').toRecord());
  });
  const output = await h.useCase.execute({ workOrderId: 'wo-2' });
  assert.equal(output.status, 'refused');
  if (output.status !== 'refused') return;
  assert.match(output.reason, /wo-waiting/);
});

test('умерший запуск переводится в «прерван» и не мешает новому', async () => {
  const h = harness(({ files, clock }) => {
    const dead = order('wo-dead');
    dead.start();
    dead.noteSession('session-x');
    dead.advanceFold(0, clock.now().getTime() - 200_000); // молчание дольше 90 с
    files.records.set('wo-dead', dead.toRecord());
    files.records.set('wo-2', order('wo-2').toRecord());
  });
  const output = await h.useCase.execute({ workOrderId: 'wo-2' });
  assert.equal(output.status, 'started');
  assert.equal(h.files.records.get('wo-dead')?.state, 'interrupted');
});

test('повторный запуск прерванного: новый номер запуска', async () => {
  const h = harness(({ files, clock }) => {
    const dead = order('wo-1');
    dead.start();
    dead.markInterrupted('итог не получен');
    files.records.set('wo-1', dead.toRecord());
  });
  const output = await h.useCase.execute({ workOrderId: 'wo-1' });
  assert.equal(output.status, 'started');
  assert.equal(h.files.records.get('wo-1')?.runNumber, 2);
});

test('принятый Наряд повторно не запускается', async () => {
  const h = harness(({ files }) => {
    const accepted = order('wo-1');
    accepted.start();
    accepted.apply({ type: 'run-completed', outcome: 'accepted', report: { conclusion: '', findings: [], verified: [], notCovered: [] } });
    files.records.set('wo-1', accepted.toRecord());
  });
  const output = await h.useCase.execute({ workOrderId: 'wo-1' });
  assert.equal(output.status, 'refused');
  if (output.status !== 'refused') return;
  assert.match(output.reason, /принято/);
});

test('Наряда нет — отказ', async () => {
  const h = harness();
  const output = await h.useCase.execute({ workOrderId: 'wo-missing' });
  assert.equal(output.status, 'refused');
  if (output.status !== 'refused') return;
  assert.match(output.reason, /Наряда нет/);
});

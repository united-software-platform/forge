// Задача 4.7: сценарий результата — принятый Наряд отдаёт комплект через
// экспортёр один раз, запись в dest внутри разрешённых корней со сверкой
// контрольных сумм, иначе текстовые файлы в ответе; отклонённый и не
// доведённый — исход и причина без комплекта; выполняющийся — состояние.

import test from 'node:test';
import assert from 'node:assert/strict';
import { WorkOrder } from '../../../src/data-model/work-orders/domain/work-order.ts';
import type { WorkOrderOutcome } from '../../../src/data-model/work-orders/domain/work-order.ts';
import { GetWorkOrderResultUseCase } from '../../../src/data-model/work-orders/application/get-work-order-result.ts';
import type { KitExporter } from '../../../src/data-model/work-orders/application/contracts.ts';
import { StateRefresher } from '../../../src/data-model/work-orders/application/state-refresher.ts';
import { FakeClock, MemoryJournal, MemoryWorkOrderFiles } from './fakes.ts';

function finishedOrder(outcome: WorkOrderOutcome): WorkOrder {
  const wo = WorkOrder.create('wo-1', 'Модель заказов', {
    project: '.tmp/model-change',
    package: '',
    database: 'forge_verification',
    index_prefix: 'forge_verification_',
    max_attempts: 3,
    insecure_tls: true,
  });
  wo.start();
  wo.apply({ type: 'run-completed', outcome, report: { conclusion: `Изменение модели ${outcome}`, findings: [], verified: [], notCovered: [] } });
  return wo;
}

/** Подставной экспортёр: запоминает вводы, ответы сконфигурированы. */
function stubExporter(response: 'kit' | 'outside-roots' | 'no-snapshot'): KitExporter & { calls: unknown[] } {
  const calls: unknown[] = [];
  return {
    calls,
    async export(input) {
      calls.push(input);
      if (response !== 'kit') {
        return {
          status: 'refused',
          reason: response === 'outside-roots' ? 'каталог вне разрешённых корней' : 'снимка Данных наката нет',
        };
      }
      return {
        status: 'kit',
        kit: {
          manifestOrigin: 'Наряд wo-1, запуск 1',
          manifestFiles: [{ path: 'changelogs/root-changelog.xml', sha256: 'ab'.repeat(32), size: 10 }],
          writtenTo: input.dest ?? null,
          textFiles: input.dest === undefined ? [{ path: 'changelogs/root-changelog.xml', content: 'x' }] : null,
        },
      };
    },
  };
}

function harness(order: WorkOrder, exporter: KitExporter, destRoots: string[] = ['/tmp/dest']) {
  const files = new MemoryWorkOrderFiles();
  const journal = new MemoryJournal();
  const clock = new FakeClock();
  const refresher = new StateRefresher({ store: files, repository: files, journal, clock });
  files.records.set(order.id, order.toRecord());
  const useCase = new GetWorkOrderResultUseCase({ refresher, kitExporter: exporter, destRoots });
  return { useCase };
}

test('принятый Наряд с каталогом — комплект записан, манифест в ответе', async () => {
  const exporter = stubExporter('kit');
  const h = harness(finishedOrder('accepted'), exporter);
  const output = await h.useCase.execute({ workOrderId: 'wo-1', dest: '/tmp/dest/kit' });
  assert.equal(output.status, 'kit');
  if (output.status !== 'kit') return;
  assert.equal(output.kit.writtenTo, '/tmp/dest/kit');
  assert.equal(output.kit.textFiles, null);
  assert.deepEqual(exporter.calls, [
    { workOrderId: 'wo-1', runNumber: 1, dest: '/tmp/dest/kit', destRoots: ['/tmp/dest'] },
  ]);
});

test('принятый Наряд без каталога — текстовые файлы в ответе', async () => {
  const exporter = stubExporter('kit');
  const h = harness(finishedOrder('accepted'), exporter);
  const output = await h.useCase.execute({ workOrderId: 'wo-1', dest: undefined });
  assert.equal(output.status, 'kit');
  if (output.status !== 'kit') return;
  assert.equal(output.kit.writtenTo, null);
  assert.deepEqual(output.kit.textFiles?.map((f) => f.path), ['changelogs/root-changelog.xml']);
});

test('каталог вне корней — отказ, экспортёр решает по корням сервера', async () => {
  const exporter = stubExporter('outside-roots');
  const h = harness(finishedOrder('accepted'), exporter);
  const output = await h.useCase.execute({ workOrderId: 'wo-1', dest: '/elsewhere/kit' });
  assert.equal(output.status, 'refused');
  assert.match(output.status === 'refused' ? output.reason : '', /вне разрешённых корней/);
});

test('отклонённый — исход и причина, экспортёр не вызван', async () => {
  const exporter = stubExporter('kit');
  const h = harness(finishedOrder('rejected'), exporter);
  const output = await h.useCase.execute({ workOrderId: 'wo-1', dest: '/tmp/dest/kit' });
  assert.equal(output.status, 'outcome');
  if (output.status !== 'outcome') return;
  assert.equal(output.outcomeTitle, 'отклонено');
  assert.equal(exporter.calls.length, 0);
});

test('не доведённый — исход без комплекта', async () => {
  const exporter = stubExporter('kit');
  const h = harness(finishedOrder('not_completed'), exporter);
  const output = await h.useCase.execute({ workOrderId: 'wo-1' });
  assert.equal(output.status, 'outcome');
  assert.equal(output.status === 'outcome' ? output.outcomeTitle : '', 'не доведено');
});

test('выполняющийся — состояние, комплекта нет', async () => {
  const running = WorkOrder.create('wo-1', 'Намерение', {
    project: '.tmp/model-change',
    package: '',
    database: 'forge_verification',
    index_prefix: 'forge_verification_',
    max_attempts: 3,
    insecure_tls: true,
  });
  running.start();
  const exporter = stubExporter('kit');
  const h = harness(running, exporter);
  const output = await h.useCase.execute({ workOrderId: 'wo-1' });
  assert.equal(output.status, 'state');
  assert.equal(output.status === 'state' ? output.stateTitle : '', 'выполняется');
  assert.equal(exporter.calls.length, 0);
});

test('Наряда нет — not-found', async () => {
  const exporter = stubExporter('kit');
  const h = harness(finishedOrder('accepted'), exporter);
  const output = await h.useCase.execute({ workOrderId: 'wo-missing' });
  assert.equal(output.status, 'not-found');
});

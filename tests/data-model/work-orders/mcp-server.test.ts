// Задача 6.1 (work-order-mcp): сервер MCP через транспорт в памяти SDK —
// схемы (неизвестный аргумент отклонён), форма результата каждого
// инструмента, отказ — ошибкой инструмента с причиной. Задача 5.1
// (work-order-remote-parity): инструменты get_work_order_stop_sign
// и cancel_work_order — строгие схемы, форма результата, отказ без
// причины не отдаётся.

import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { WorkOrder } from '../../../src/data-model/work-orders/domain/work-order.ts';
import { CancelWorkOrderUseCase } from '../../../src/data-model/work-orders/application/cancel-work-order.ts';
import { CreateWorkOrderUseCase } from '../../../src/data-model/work-orders/application/create-work-order.ts';
import { GetWorkOrderResultUseCase } from '../../../src/data-model/work-orders/application/get-work-order-result.ts';
import { GetWorkOrderStopSignUseCase } from '../../../src/data-model/work-orders/application/get-work-order-stop-sign.ts';
import { GetWorkOrderUseCase } from '../../../src/data-model/work-orders/application/get-work-order.ts';
import { StartWorkOrderUseCase } from '../../../src/data-model/work-orders/application/start-work-order.ts';
import { SubmitDecisionUseCase } from '../../../src/data-model/work-orders/application/submit-decision.ts';
import { StateRefresher } from '../../../src/data-model/work-orders/application/state-refresher.ts';
import type { KitExporter } from '../../../src/data-model/work-orders/application/contracts.ts';
import { createWorkOrderServer } from '../../../src/data-model/work-orders/infrastructure/mcp/server.ts';
import {
  FakeClock,
  MemoryJournal,
  MemoryWorkOrderFiles,
  SequentialIds,
  StubDecisionSignal,
  StubLauncher,
  StubStopSignFiles,
  StubStopSignal,
} from './fakes.ts';

/** Сигнал остановки, при ожидании выхода дописывающий в журнал запись
 *  process-exit с признаком — как супервизор после SIGKILL. */
class ExitOnAwaitSignal extends StubStopSignal {
  private readonly journal: MemoryJournal;
  private readonly workOrderId: string;

  constructor(journal: MemoryJournal, workOrderId: string) {
    super();
    this.journal = journal;
    this.workOrderId = workOrderId;
    this.exitedResult = true;
  }

  override async awaitExited(): Promise<boolean> {
    this.journal.lines(this.workOrderId, 1).push({
      event: { type: 'process-exited', code: null, signal: 'SIGKILL', stopped: true },
    });
    return true;
  }
}

function kitExporterStub(): KitExporter {
  return {
    async export() {
      return {
        status: 'kit',
        kit: {
          manifestOrigin: 'Наряд wo-1, запуск 1',
          manifestFiles: [{ path: 'changelogs/root-changelog.xml', sha256: 'ab'.repeat(32), size: 4 }],
          writtenTo: null,
          textFiles: [{ path: 'README.md', content: 'инструкция' }],
        },
      };
    },
  };
}

async function makeClient(
  prepare?: (files: MemoryWorkOrderFiles, journal: MemoryJournal, stopFiles: StubStopSignFiles) => void,
  makeStopSignal: (journal: MemoryJournal) => StubStopSignal = () => new StubStopSignal(),
) {
  const files = new MemoryWorkOrderFiles();
  const journal = new MemoryJournal();
  const clock = new FakeClock();
  const stopFiles = new StubStopSignFiles();
  prepare?.(files, journal, stopFiles);
  const refresher = new StateRefresher({ store: files, repository: files, journal, clock });
  const launcher = new StubLauncher();
  const signal = new StubDecisionSignal();
  const stopSignal = makeStopSignal(journal);
  const server = createWorkOrderServer({
    create: new CreateWorkOrderUseCase({ store: files, repository: files, ids: new SequentialIds() }),
    start: new StartWorkOrderUseCase({
      store: files,
      repository: files,
      refresher,
      launcher,
      runIdTimeoutMs: 200,
      pollIntervalMs: 5,
    }),
    get: new GetWorkOrderUseCase({ refresher, signal }),
    submit: new SubmitDecisionUseCase({ repository: files, refresher, signal, takenTimeoutMs: 10 }),
    result: new GetWorkOrderResultUseCase({ refresher, kitExporter: kitExporterStub(), destRoots: [] }),
    stopSign: new GetWorkOrderStopSignUseCase({ refresher, files: stopFiles, signal }),
    cancel: new CancelWorkOrderUseCase({ refresher, repository: files, signal: stopSignal, exitTimeoutMs: 10 }),
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(clientTransport);
  return { client, files, journal, signal };
}

/** Вызов инструмента с приведением типа результата SDK. */
async function callToolOf(client: Client, request: { name: string; arguments?: Record<string, unknown> }): Promise<CallToolResult> {
  return (await client.callTool(request)) as unknown as CallToolResult;
}

function parsed(result: CallToolResult): any {
  assert.notEqual(result.isError, true, `отказ: ${JSON.stringify(result.content)}`);
  return JSON.parse((result.content as { type: 'text'; text: string }[])[0].text);
}

function refusalText(result: CallToolResult): string {
  assert.equal(result.isError, true, 'ожидался отказ');
  return (result.content as { type: 'text'; text: string }[])[0].text;
}

/** Запускает Наряд и дожидается строки run-launched в подставном журнале. */
async function started(client: Client, journal: MemoryJournal, workOrderId: string): Promise<void> {
  const startPromise = callToolOf(client, { name: 'start_work_order', arguments: { work_order_id: workOrderId } });
  setTimeout(() => {
    journal.lines(workOrderId, 1).push({ event: { type: 'run-launched', runId: 'run-9', sessionId: 'sess-head', stages: ['шаг 1'] } });
  }, 5);
  const output = parsed(await startPromise);
  assert.equal(output.status, 'started');
}

test('create_work_order: создаёт Наряд, возвращает идентификатор', async () => {
  const { client } = await makeClient();
  const result = await callToolOf(client, { name: 'create_work_order', arguments: { intent: 'Модель заказов', max_attempts: 2 } });
  const output = parsed(result);
  assert.equal(output.status, 'created');
  assert.match(output.id, /^wo-/);
});

test('create_work_order: неизвестный аргумент отвергается схемой', async () => {
  const { client } = await makeClient();
  const result = await callToolOf(client, {
    name: 'create_work_order',
    arguments: { intent: 'x', databse: 'forge_verification' } as Record<string, unknown>,
  });
  assert.match(refusalText(result), /databse/);
});

test('create_work_order: пустое Намерение — отказ с причиной', async () => {
  const { client } = await makeClient();
  const result = await callToolOf(client, { name: 'create_work_order', arguments: { intent: '   ' } });
  assert.match(refusalText(result), /Намерение пусто/);
});

test('start_work_order и get_work_order: идентификаторы и состояние', async () => {
  const { client, journal } = await makeClient();
  const created = parsed(await callToolOf(client, { name: 'create_work_order', arguments: { intent: 'Модель заказов' } }));
  const startPromise = callToolOf(client, { name: 'start_work_order', arguments: { work_order_id: created.id } });
  setTimeout(() => {
    journal.lines(created.id, 1).push({ event: { type: 'run-launched', runId: 'run-9', sessionId: 'sess-head', stages: ['шаг 1'] } });
  }, 5);
  const started = parsed(await startPromise);
  assert.equal(started.status, 'started');
  assert.equal(started.sessionId, 'session-1');
  assert.equal(started.harnessRunId, 'run-9');

  const state = parsed(await callToolOf(client, { name: 'get_work_order', arguments: { work_order_id: created.id } }));
  assert.equal(state.state, 'running');
  assert.equal(state.stateTitle, 'выполняется');
  assert.deepEqual(state.stageNames, ['шаг 1']);
});

test('start_work_order: Наряд не найден — отказ с причиной', async () => {
  const { client } = await makeClient();
  const result = await callToolOf(client, { name: 'start_work_order', arguments: { work_order_id: 'wo-nope' } });
  assert.match(refusalText(result), /Наряда нет/);
});

test('submit_decision: ответ и признак забрано; без вопроса — отказ', async () => {
  const { client, journal } = await makeClient();
  const created = parsed(await callToolOf(client, { name: 'create_work_order', arguments: { intent: 'x' } }));
  await started(client, journal, created.id);
  journal.lines(created.id, 1).push({
    event: { type: 'question-raised', questionId: 'q-1', stopSign: 1, question: 'Вопрос', report: 'Отчёт' },
  });
  const state = parsed(await callToolOf(client, { name: 'get_work_order', arguments: { work_order_id: created.id } }));
  assert.equal(state.stateTitle, 'ждёт решения');

  const submitted = parsed(
    await callToolOf(client, {
      name: 'submit_decision',
      arguments: { work_order_id: created.id, decider: 'human', action: 'rework', reason: 'добавить Платёж' },
    }),
  );
  assert.equal(submitted.status, 'submitted');
  assert.equal(submitted.answer, 'отвечает человек: доработать. Что изменить: добавить Платёж');
  assert.equal(submitted.taken, true);

  const repeat = await callToolOf(client, {
    name: 'submit_decision',
    arguments: { work_order_id: created.id, decider: 'human', action: 'continue' },
  });
  assert.match(refusalText(repeat), /не ждёт решения/);
});

test('submit_decision: LLM-агент на стоп-знаке 3 — отказ с причиной', async () => {
  const { client, journal } = await makeClient();
  const created = parsed(await callToolOf(client, { name: 'create_work_order', arguments: { intent: 'x' } }));
  await started(client, journal, created.id);
  journal.lines(created.id, 1).push({
    event: { type: 'question-raised', questionId: 'q-3', stopSign: 3, question: 'Согласование', report: 'Отчёт' },
  });
  const result = await callToolOf(client, {
    name: 'submit_decision',
    arguments: { work_order_id: created.id, decider: 'agent', business: 'x' },
  });
  assert.match(refusalText(result), /решают люди/);
});

test('get_work_order_result: принятому — комплект с манифестом', async () => {
  const { client, journal } = await makeClient((files) => {
    const wo = WorkOrder.create('wo-1', 'Намерение', {
      project: '.tmp/model-change',
      package: '',
      database: 'forge_verification',
      index_prefix: 'forge_verification_',
      max_attempts: 3,
      insecure_tls: true,
    });
    wo.start();
    wo.apply({ type: 'run-completed', outcome: 'accepted', report: { conclusion: 'Изменение модели принято', findings: [], verified: [], notCovered: [] } });
    files.records.set('wo-1', wo.toRecord());
  });
  void journal;
  const output = parsed(await callToolOf(client, { name: 'get_work_order_result', arguments: { work_order_id: 'wo-1' } }));
  assert.equal(output.manifestOrigin, 'Наряд wo-1, запуск 1');
  assert.ok(output.manifestFiles.length > 0);
  assert.ok(output.textFiles.some((file: { path: string }) => file.path === 'README.md'));
});

test('get_work_order_result: отклонённому — исход без комплекта', async () => {
  const { client } = await makeClient((files) => {
    const wo = WorkOrder.create('wo-1', 'Намерение', {
      project: '.tmp/x',
      package: '',
      database: 'forge_verification',
      index_prefix: 'forge_verification_',
      max_attempts: 3,
      insecure_tls: true,
    });
    wo.start();
    wo.apply({ type: 'run-completed', outcome: 'rejected', report: { conclusion: 'Изменение модели отклонено', findings: [], verified: [], notCovered: [] } });
    files.records.set('wo-1', wo.toRecord());
  });
  const output = parsed(await callToolOf(client, { name: 'get_work_order_result', arguments: { work_order_id: 'wo-1' } }));
  assert.equal(output.status, 'outcome');
  assert.equal(output.outcomeTitle, 'отклонено');
});

test('get_work_order_stop_sign: вопрос, отчёт, признак ожидания и файлы с содержимым', async () => {
  const { client } = await makeClient((files, _journal, stopFiles) => {
    const wo = WorkOrder.create('wo-1', 'Намерение', {
      project: '.tmp/model-change',
      package: '',
      database: 'forge_verification',
      index_prefix: 'forge_verification_',
      max_attempts: 3,
      insecure_tls: true,
    });
    wo.start();
    wo.apply({ type: 'stage-reported', attempt: 1, stage: 'формирование', result: 'черновик готов' });
    wo.apply({ type: 'question-raised', questionId: 'q-1', stopSign: 1, question: 'Черновик готов?', report: 'Отчёт стоп-знака' });
    files.records.set('wo-1', wo.toRecord());
    stopFiles.snapshots.set('q-1', {
      draft: [{ path: 'buf.yaml', content: 'version: v2\n', sha256: 'ab'.repeat(32), size: 12 }],
      applyData: [],
    });
  });
  const output = parsed(await callToolOf(client, { name: 'get_work_order_stop_sign', arguments: { work_order_id: 'wo-1' } }));
  assert.equal(output.questionId, 'q-1');
  assert.equal(output.stopSign, 1);
  assert.equal(output.attempt, 1);
  assert.equal(output.question, 'Черновик готов?');
  assert.equal(output.report, 'Отчёт стоп-знака');
  assert.equal(output.sessionWaiting, false);
  assert.equal(output.decision, null);
  assert.deepEqual(output.draft, [{ path: 'buf.yaml', content: 'version: v2\n', sha256: 'ab'.repeat(32), size: 12 }]);
  assert.deepEqual(output.applyData, [], 'на стоп-знаке 1 Данных наката нет');
});

test('get_work_order_stop_sign: по идентификатору вопроса после решения', async () => {
  const { client } = await makeClient((files, _journal, stopFiles) => {
    const wo = WorkOrder.create('wo-1', 'Намерение', {
      project: '.tmp/model-change',
      package: '',
      database: 'forge_verification',
      index_prefix: 'forge_verification_',
      max_attempts: 3,
      insecure_tls: true,
    });
    wo.start();
    wo.apply({ type: 'question-raised', questionId: 'q-1', stopSign: 1, question: 'Вопрос', report: 'Отчёт' });
    wo.submitDecision({ decider: 'human', action: 'continue' });
    files.records.set('wo-1', wo.toRecord());
    stopFiles.snapshots.set('q-1', { draft: [], applyData: [] });
  });
  const output = parsed(
    await callToolOf(client, { name: 'get_work_order_stop_sign', arguments: { work_order_id: 'wo-1', question_id: 'q-1' } }),
  );
  assert.equal(output.questionId, 'q-1');
  assert.equal(output.decision.decision.decider, 'human');
  assert.match(output.decision.answer, /продолжить/);
});

test('get_work_order_stop_sign: неизвестный аргумент отвергается схемой', async () => {
  const { client } = await makeClient();
  const result = await callToolOf(client, {
    name: 'get_work_order_stop_sign',
    arguments: { work_order_id: 'wo-1', question_id: 'q-1', extra: 'x' } as Record<string, unknown>,
  });
  assert.match(refusalText(result), /extra/);
});

test('get_work_order_stop_sign: снимка нет — отказ с причиной', async () => {
  const { client } = await makeClient((files) => {
    const wo = WorkOrder.create('wo-1', 'Намерение', {
      project: '.tmp/model-change',
      package: '',
      database: 'forge_verification',
      index_prefix: 'forge_verification_',
      max_attempts: 3,
      insecure_tls: true,
    });
    wo.start();
    wo.apply({ type: 'question-raised', questionId: 'q-1', stopSign: 1, question: 'Вопрос', report: 'Отчёт' });
    files.records.set('wo-1', wo.toRecord());
  });
  const result = await callToolOf(client, { name: 'get_work_order_stop_sign', arguments: { work_order_id: 'wo-1' } });
  assert.match(refusalText(result), /не сделан/);
});

test('cancel_work_order: остановленный Наряд — stopped с состоянием и причиной', async () => {
  const { client } = await makeClient(
    (files) => {
      const wo = WorkOrder.create('wo-1', 'Намерение', {
        project: '.tmp/model-change',
        package: '',
        database: 'forge_verification',
        index_prefix: 'forge_verification_',
        max_attempts: 3,
        insecure_tls: true,
      });
      wo.start();
      files.records.set('wo-1', wo.toRecord());
    },
    (journal) => new ExitOnAwaitSignal(journal, 'wo-1'),
  );
  const output = parsed(await callToolOf(client, { name: 'cancel_work_order', arguments: { work_order_id: 'wo-1' } }));
  assert.equal(output.status, 'stopped');
  assert.equal(output.state, 'interrupted');
  assert.equal(output.stateTitle, 'прерван');
  assert.equal(output.reason, 'остановлен вызвавшим');
});

test('cancel_work_order: сеанс не вышел за предел — stopping с состоянием', async () => {
  const { client } = await makeClient((files) => {
    const wo = WorkOrder.create('wo-1', 'Намерение', {
      project: '.tmp/model-change',
      package: '',
      database: 'forge_verification',
      index_prefix: 'forge_verification_',
      max_attempts: 3,
      insecure_tls: true,
    });
    wo.start();
    files.records.set('wo-1', wo.toRecord());
  });
  const output = parsed(await callToolOf(client, { name: 'cancel_work_order', arguments: { work_order_id: 'wo-1' } }));
  assert.equal(output.status, 'stopping');
  assert.equal(output.state, 'running');
  assert.equal(output.stateTitle, 'выполняется');
});

test('cancel_work_order: не идущий Наряд — отказ с причиной из Домена', async () => {
  const { client } = await makeClient((files) => {
    files.records.set('wo-1', WorkOrder.create('wo-1', 'Намерение', {
      project: '.tmp/model-change',
      package: '',
      database: 'forge_verification',
      index_prefix: 'forge_verification_',
      max_attempts: 3,
      insecure_tls: true,
    }).toRecord());
  });
  const result = await callToolOf(client, { name: 'cancel_work_order', arguments: { work_order_id: 'wo-1' } });
  assert.match(refusalText(result), /«создан»/);
});

test('cancel_work_order: неизвестный аргумент отвергается схемой', async () => {
  const { client } = await makeClient();
  const result = await callToolOf(client, {
    name: 'cancel_work_order',
    arguments: { work_order_id: 'wo-1', force: true } as Record<string, unknown>,
  });
  assert.match(refusalText(result), /force/);
});

test('отказ без причины не отдаётся: у каждого отказа есть текст', async () => {
  const { client } = await makeClient();
  for (const call of [
    { name: 'start_work_order', arguments: { work_order_id: 'wo-nope' } },
    { name: 'get_work_order', arguments: { work_order_id: 'wo-nope' } },
    { name: 'submit_decision', arguments: { work_order_id: 'wo-nope', decider: 'human', action: 'continue' } },
    { name: 'get_work_order_result', arguments: { work_order_id: 'wo-nope' } },
    { name: 'get_work_order_stop_sign', arguments: { work_order_id: 'wo-nope' } },
    { name: 'cancel_work_order', arguments: { work_order_id: 'wo-nope' } },
  ]) {
    const result = await callToolOf(client, call);
    const text = refusalText(result);
    assert.ok(text.trim().length > 0, `пустой отказ у ${call.name}`);
  }
});

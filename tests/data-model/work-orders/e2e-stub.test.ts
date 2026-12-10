// Задача 6.3: сквозной тест без квоты — подставной Agent CLI печатает
// сценарий журнала, в подставном проекте подготовлены Данные наката.
// Через транспорт в памяти SDK: создать → запустить (идентификаторы
// вернулись) → прочитать состояние (ждёт решения, стоп-знак 1, отчёт) →
// второй запуск отклонён с именем Наряда → передать решение → состояние
// «выполняется» → завершение → исход → результат с записью в каталог
// и сверкой сумм. Отдельно: «прекратить» — «не доведено» и результата
// без комплекта нет, сеанс вышел без итога — «прерван» и повторный запуск
// разрешён, принятый Наряд повторно не запускается, новый экземпляр сервера
// над тем же каталогом возвращает то же состояние.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { buildWorkOrderServerDeps } from '../../../src/data-model/work-orders/infrastructure/mcp/serve.ts';
import { createWorkOrderServer } from '../../../src/data-model/work-orders/infrastructure/mcp/server.ts';

const forgeRoot = resolve(import.meta.dirname, '../../..');
const stubSession = join(import.meta.dirname, 'stub-session-e2e.mjs');

interface ClientBundle {
  client: Client;
}

async function newClient(baseDir: string, destRoot: string, stubMode?: string, terminal?: string): Promise<ClientBundle> {
  const server = createWorkOrderServer(
    buildWorkOrderServerDeps({
      workOrdersDir: join(baseDir, 'work-orders'),
      forgeRoot,
      destRoots: [destRoot],
      env: {
        ...process.env,
        WORK_ORDER_ZCODE_COMMAND: `node ${stubSession}`,
        ZAI_BASE_URL: '127.0.0.1:1',
        ZAI_AUTH_TOKEN: 'probe-token-xyz',
        WORK_ORDER_MODEL: 'probe/model-a',
        STUB_WORK_ORDERS_DIR: join(baseDir, 'work-orders'),
        ...(stubMode === undefined ? {} : { STUB_SESSION_MODE: stubMode }),
        ...(terminal === undefined ? {} : { STUB_TERMINAL: terminal }),
      },
      runIdTimeoutMs: 20_000,
      pollIntervalMs: 100,
      takenTimeoutMs: 5_000,
    }),
  );
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'e2e', version: '1.0.0' });
  await client.connect(clientTransport);
  return { client };
}

async function call(client: Client, name: string, args?: Record<string, unknown>): Promise<any> {
  const result = (await client.callTool({ name, arguments: args })) as unknown as CallToolResult;
  const text = (result.content as { type: 'text'; text: string }[])[0].text;
  if (result.isError === true) {
    return { isError: true, reason: text };
  }
  return JSON.parse(text);
}

async function pollUntil(probe: () => Promise<boolean>, limitMs: number, what: string): Promise<void> {
  const deadline = Date.now() + limitMs;
  for (;;) {
    if (await probe()) return;
    if (Date.now() >= deadline) {
      throw new Error(`не дождались: ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

interface Sandbox {
  baseDir: string;
  destRoot: string;
  projectRelative: string;
}

async function sandbox(): Promise<Sandbox> {
  const baseDir = await mkdtemp(join(forgeRoot, '.tmp', 'forge-wo-e2e-'));
  const destRoot = await mkdtemp(join(tmpdir(), 'forge-wo-e2e-dest-'));
  const projectDir = join(baseDir, 'project');
  await mkdir(join(projectDir, 'apply-data/changelogs'), { recursive: true });
  await mkdir(join(projectDir, 'apply-data/opensearch'), { recursive: true });
  await writeFile(join(projectDir, 'apply-data/changelogs/root-changelog.xml'), 'root-changelog-e2e\n');
  await writeFile(join(projectDir, 'apply-data/opensearch/order.json'), '{"e2e": true}\n');
  return { baseDir, destRoot, projectRelative: relative(forgeRoot, projectDir) };
}

test('сквозной сценарий: создать → запустить → решение → исход → комплект', async () => {
  const box = await sandbox();
  const { client } = await newClient(box.baseDir, box.destRoot);

  const created = await call(client, 'create_work_order', { intent: 'Модель заказов', project: box.projectRelative });
  assert.equal(created.status, 'created');
  const id = created.id;

  const started = await call(client, 'start_work_order', { work_order_id: id });
  assert.equal(started.status, 'started');
  assert.ok(started.sessionId.length > 0, 'идентификатор сеанса вернулся');
  assert.equal(started.harnessRunId, 'dwfrun-e6e4ca22-4066-45ee-ae24-6ace87abcb1f');

  await pollUntil(async () => (await call(client, 'get_work_order', { work_order_id: id })).stateTitle === 'ждёт решения', 30_000, 'ждёт решения');
  const awaiting = await call(client, 'get_work_order', { work_order_id: id });
  assert.equal(awaiting.pendingQuestion.stopSign, 1);
  assert.ok(awaiting.pendingQuestion.report.length > 0, 'отчёт стоп-знака в состоянии');
  assert.equal(awaiting.pendingQuestion.sessionWaiting, false, 'маркера ожидания нет');
  const questionId = awaiting.pendingQuestion.id;

  // Второй запуск отклонён с именем выполняющегося Наряда.
  const second = await call(client, 'create_work_order', { intent: 'Другое Намерение', project: box.projectRelative });
  const secondStart = await call(client, 'start_work_order', { work_order_id: second.id });
  assert.equal(secondStart.isError, true);
  assert.match(secondStart.reason, new RegExp(id));

  // Ответ дошёл дословно; процесс забрал решение.
  const submitted = await call(client, 'submit_decision', {
    work_order_id: id,
    decider: 'human',
    action: 'continue',
  });
  assert.equal(submitted.status, 'submitted');
  assert.equal(submitted.answer, 'отвечает человек: продолжить');
  assert.equal(submitted.taken, true);

  // Состояние после решения — уже не ждёт: «выполняется», а мгновенный
  // подставной сеанс мог успеть и завершиться; переход к «выполняется»
  // доказан тестами сценария решения.
  const afterDecision = await call(client, 'get_work_order', { work_order_id: id });
  assert.notEqual(afterDecision.stateTitle, 'ждёт решения');
  await pollUntil(async () => (await call(client, 'get_work_order', { work_order_id: id })).state === 'finished', 30_000, 'завершение');
  const finished = await call(client, 'get_work_order', { work_order_id: id });
  assert.equal(finished.outcome, 'accepted');
  assert.match(finished.report.conclusion, /^Изменение модели принято/);

  // Ответ в журнале дословно — по записи решения в каталоге.
  const answerFile = JSON.parse(
    await readFile(join(box.baseDir, 'work-orders', id, 'runs', '1', 'decisions', `${questionId}.json`), 'utf8'),
  );
  assert.equal(answerFile.answer, 'отвечает человек: продолжить');

  // Результат: запись в каталог внутри разрешённого корня со сверкой сумм.
  const dest = join(box.destRoot, 'kit');
  const kit = await call(client, 'get_work_order_result', { work_order_id: id, dest });
  assert.equal(kit.writtenTo, dest);
  const entry = kit.manifestFiles.find((file: { path: string }) => file.path === 'changelogs/root-changelog.xml');
  const bytes = await readFile(join(dest, 'changelogs/root-changelog.xml'));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), entry.sha256);

  // Принятый Наряд повторно не запускается.
  const restart = await call(client, 'start_work_order', { work_order_id: id });
  assert.equal(restart.isError, true);
  assert.match(restart.reason, /принято/);

  // Новый экземпляр сервера над тем же каталогом — то же состояние.
  const { client: freshClient } = await newClient(box.baseDir, box.destRoot);
  const same = await call(freshClient, 'get_work_order', { work_order_id: id });
  assert.equal(same.state, 'finished');
  assert.equal(same.outcome, 'accepted');
});

test('«прекратить» — «не доведено», результата без комплекта нет', async () => {
  const box = await sandbox();
  const { client } = await newClient(box.baseDir, box.destRoot, 'wait-answer', 'terminal-not-completed.ndjson');
  const created = await call(client, 'create_work_order', { intent: 'Намерение', project: box.projectRelative });
  await call(client, 'start_work_order', { work_order_id: created.id });

  await pollUntil(async () => (await call(client, 'get_work_order', { work_order_id: created.id })).stateTitle === 'ждёт решения', 30_000, 'ждёт решения');
  const submitted = await call(client, 'submit_decision', {
    work_order_id: created.id,
    decider: 'agent',
    action: 'stop',
  });
  assert.equal(submitted.answer, 'отвечает агент: прекратить');

  await pollUntil(async () => (await call(client, 'get_work_order', { work_order_id: created.id })).state === 'finished', 30_000, 'завершение');
  const finished = await call(client, 'get_work_order', { work_order_id: created.id });
  assert.equal(finished.outcome, 'not_completed');

  const result = await call(client, 'get_work_order_result', { work_order_id: created.id });
  assert.equal(result.status, 'outcome');
  assert.equal(result.outcomeTitle, 'не доведено');
});

test('сеанс вышел без итога — «прерван», повторный запуск разрешён', async () => {
  const box = await sandbox();
  const { client } = await newClient(box.baseDir, box.destRoot, 'no-result');
  const created = await call(client, 'create_work_order', { intent: 'Намерение', project: box.projectRelative });
  await call(client, 'start_work_order', { work_order_id: created.id });

  await pollUntil(async () => (await call(client, 'get_work_order', { work_order_id: created.id })).state === 'interrupted', 30_000, 'прерван');
  const interrupted = await call(client, 'get_work_order', { work_order_id: created.id });
  assert.equal(interrupted.outcomeReason, 'итог не получен');

  const restart = await call(client, 'start_work_order', { work_order_id: created.id });
  assert.equal(restart.status, 'started');
  assert.equal(restart.runNumber ?? undefined, undefined); // номер внутри записи, не в ответе
});

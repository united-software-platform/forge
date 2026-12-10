// Задача 5.4: супервизор запуска и подставной сеанс (сценарий Node,
// печатающий фикстуру) — порождение без оболочки из корня forge, журнал
// только разрешённых типов строк, запись каждые 30 с (здесь — чаще),
// снимок apply-data/ по завершающему уведомлению, запись process-exit,
// удаление файла провайдеров при любом выходе.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkOrder } from '../../../src/data-model/work-orders/domain/work-order.ts';
import { FileWorkOrderRepository } from '../../../src/data-model/work-orders/infrastructure/files/repository.ts';
import { FileWorkOrderStore, runDirPath } from '../../../src/data-model/work-orders/infrastructure/files/store.ts';
import { supervise } from '../../../src/data-model/work-orders/infrastructure/supervisor.ts';
import { ZCODE_COMMAND_VARIABLE } from '../../../src/data-model/work-orders/infrastructure/zcode/session.ts';

const stubSession = join(import.meta.dirname, 'stub-session.mjs');

interface Sandbox {
  workOrdersDir: string;
  forgeRoot: string;
  providerDir: string;
  projectDir: string;
}

async function sandbox(project: string): Promise<Sandbox> {
  const base = await mkdtemp(join(tmpdir(), 'forge-wo-supervisor-'));
  const workOrdersDir = join(base, 'work-orders');
  const forgeRoot = join(base, 'forge-root');
  const providerDir = join(base, 'provider-tmp');
  const projectDir = join(forgeRoot, project);
  await mkdir(join(projectDir, 'apply-data/changelogs'), { recursive: true });
  await mkdir(join(projectDir, 'apply-data/opensearch'), { recursive: true });
  await mkdir(providerDir, { recursive: true });
  await writeFile(join(projectDir, 'apply-data/changelogs/root-changelog.xml'), 'root\n');
  await writeFile(join(projectDir, 'apply-data/opensearch/order.json'), '{}\n');
  return { workOrdersDir, forgeRoot, providerDir, projectDir };
}

async function startedOrder(sandbox: Sandbox, id: string, project: string): Promise<void> {
  const wo = WorkOrder.create(id, 'Модель заказов', {
    project,
    package: '',
    database: 'forge_verification',
    index_prefix: 'forge_verification_',
    max_attempts: 3,
    insecure_tls: true,
  });
  wo.start();
  await new FileWorkOrderRepository(sandbox.workOrdersDir).save(wo);
}

function env(sandbox: Sandbox, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    [ZCODE_COMMAND_VARIABLE]: `node ${stubSession}`,
    ZAI_BASE_URL: '127.0.0.1:1',
    ZAI_AUTH_TOKEN: 'probe-token-xyz',
    WORK_ORDER_MODEL: 'probe/model-a',
    ...extra,
  };
}

test('супервизор: журнал без потока моделей и результатов инструментов, снимок, выход, уборка', async () => {
  const box = await sandbox('project-x');
  await startedOrder(box, 'wo-1', 'project-x');

  await supervise('wo-1', {
    workOrdersDir: box.workOrdersDir,
    forgeRoot: box.forgeRoot,
    env: env(box),
    providerTmpDir: box.providerDir,
    heartbeatIntervalMs: 10_000,
  });

  const runDir = runDirPath(box.workOrdersDir, 'wo-1', 1);
  const journal = await readFile(join(runDir, 'stream.ndjson'), 'utf8');
  assert.equal(journal.includes('model.streaming'), false, 'нет потока вывода моделей');
  assert.equal(journal.includes('tool.updated'), false, 'нет результатов инструментов');
  assert.ok(journal.includes('"type":"workflow.run.progress"'), 'ход процесса записан');
  assert.ok(journal.includes('"kind":"terminal"'), 'итоговое уведомление записано');
  assert.ok(journal.includes('"supervisor":"process-started"'));
  assert.ok(journal.includes('"supervisor":"snapshot"'));
  assert.ok(journal.includes('"supervisor":"process-exit"'));

  // Снимок равен каталогу apply-data проекта.
  const snapshotRoot = await readFile(join(runDir, 'apply-data/changelogs/root-changelog.xml'));
  const sourceRoot = await readFile(join(box.projectDir, 'apply-data/changelogs/root-changelog.xml'));
  assert.ok(snapshotRoot.equals(sourceRoot));

  // Файла провайдеров больше нет — каталог убран целиком.
  assert.deepEqual(await readdir(box.providerDir).catch((): string[] => []), []);

  // Контракт сеанса сохранён.
  const contract = await readFile(join(runDir, 'session-contract.md'), 'utf8');
  assert.match(contract, /model-change/);
  assert.equal(contract.includes('probe-token-xyz'), false);
});

test('супервизор: записывает heartbeat, пока сеанс жив', async () => {
  const box = await sandbox('project-y');
  await startedOrder(box, 'wo-1', 'project-y');

  await supervise('wo-1', {
    workOrdersDir: box.workOrdersDir,
    forgeRoot: box.forgeRoot,
    env: env(box, { STUB_SESSION_SLEEP_MS: '300' }),
    providerTmpDir: box.providerDir,
    heartbeatIntervalMs: 40,
  });

  const journal = await readFile(join(runDirPath(box.workOrdersDir, 'wo-1', 1), 'stream.ndjson'), 'utf8');
  const heartbeats = journal.split('\n').filter((line) => line.includes('"supervisor":"heartbeat"'));
  assert.ok(heartbeats.length >= 3, `записей супервизора ${heartbeats.length} — мало`);
});

test('супервизор: без apply-data в проекте снимок пуст, запуск завершается', async () => {
  const box = await sandbox('project-z');
  await rm(join(box.projectDir, 'apply-data'), { recursive: true, force: true });
  await startedOrder(box, 'wo-1', 'project-z');

  await supervise('wo-1', {
    workOrdersDir: box.workOrdersDir,
    forgeRoot: box.forgeRoot,
    env: env(box),
    providerTmpDir: box.providerDir,
    heartbeatIntervalMs: 10_000,
  });

  const runDir = runDirPath(box.workOrdersDir, 'wo-1', 1);
  assert.equal(await stat(join(runDir, 'apply-data')).catch(() => undefined), undefined);
  const store = new FileWorkOrderStore(box.workOrdersDir);
  const record = await store.load('wo-1');
  assert.equal(record?.state, 'running'); // состояние сворачивает сервер, не супервизор
});

// Задача 5.4 (work-order-mcp): супервизор запуска и подставной сеанс
// (сценарий Node, печатающий фикстуру) — порождение без оболочки из корня
// forge, журнал только разрешённых типов строк, запись каждые 30 с (здесь —
// чаще), снимок apply-data/ по завершающему уведомлению, запись process-exit,
// удаление файла провайдеров при любом выходе. Задачи 3.1–3.2
// (work-order-remote-parity): снимок файлов стоп-знака в момент вопроса —
// buf.yaml и proto/, на стоп-знаках 2 и 3 ещё apply-data/, неудача — ошибка
// в журнале без итогового каталога; сигнал остановки — SIGTERM, затем
// SIGKILL группе процессов, process-exit с признаком stopped.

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
  assert.ok(journal.includes('"supervisor":"process-exit"'), 'запись выхода есть');
  const exitRecord = journal
    .split('\n')
    .find((line) => line.includes('"supervisor":"process-exit"'));
  assert.equal(exitRecord?.includes('"stopped"'), false, 'без сигнала выхода — признака остановки нет');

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

/** Ждёт строку в журнале запуска — супервизор пишет асинхронно. */
async function waitJournalContains(runDir: string, needle: string, limitMs = 5_000): Promise<string> {
  const deadline = Date.now() + limitMs;
  for (;;) {
    const text = await readFile(join(runDir, 'stream.ndjson'), 'utf8').catch(() => '');
    if (text.includes(needle)) return text;
    if (Date.now() > deadline) throw new Error(`журнал не дождался «${needle}»`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** Идентификатор группы сеанса — из записи process-started. */
async function sessionGroupPid(runDir: string): Promise<number> {
  const journal = await waitJournalContains(runDir, '"supervisor":"process-started"');
  const record = journal
    .split('\n')
    .find((line) => line.includes('"supervisor":"process-started"'));
  const pid = record === undefined ? undefined : (JSON.parse(record) as { pid?: number }).pid;
  if (typeof pid !== 'number') throw new Error('в записи process-started нет pid');
  return pid;
}

/** Ждёт, пока группа процессов исчезнет — kill с сигналом 0 бросает ошибку. */
async function waitGroupGone(pid: number, limitMs = 3_000): Promise<void> {
  const deadline = Date.now() + limitMs;
  for (;;) {
    try {
      process.kill(-pid, 0);
    } catch {
      return;
    }
    if (Date.now() > deadline) throw new Error(`группа процессов ${pid} жива дольше предела`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

test('снимок стоп-знака: на стоп-знаке 1 без apply-data, на стоп-знаке 2 с ним', async () => {
  const box = await sandbox('project-stops');
  await writeFile(join(box.projectDir, 'buf.yaml'), 'version: v2\n');
  await mkdir(join(box.projectDir, 'proto/forge/model'), { recursive: true });
  await writeFile(join(box.projectDir, 'proto/forge/model/model.proto'), 'syntax = "proto3";\n');
  await startedOrder(box, 'wo-1', 'project-stops');

  await supervise('wo-1', {
    workOrdersDir: box.workOrdersDir,
    forgeRoot: box.forgeRoot,
    env: env(box, { STUB_SESSION_STOP_SIGNS: '1,2' }),
    providerTmpDir: box.providerDir,
    heartbeatIntervalMs: 10_000,
  });

  const runDir = runDirPath(box.workOrdersDir, 'wo-1', 1);
  const stops = join(runDir, 'stops');

  // Стоп-знак 1: buf.yaml и proto/ — файлы равны файлам проекта.
  const oneBuf = await readFile(join(stops, 'stub-q1/buf.yaml'));
  assert.ok(oneBuf.equals(await readFile(join(box.projectDir, 'buf.yaml'))));
  const oneProto = await readFile(join(stops, 'stub-q1/proto/forge/model/model.proto'));
  assert.ok(oneProto.equals(await readFile(join(box.projectDir, 'proto/forge/model/model.proto'))));
  assert.equal(
    await stat(join(stops, 'stub-q1/apply-data')).catch(() => undefined),
    undefined,
    'на стоп-знаке 1 apply-data не снимается',
  );

  // Стоп-знак 2: ещё apply-data/.
  assert.notEqual(
    await stat(join(stops, 'stub-q2/apply-data/changelogs/root-changelog.xml')).catch(() => undefined),
    undefined,
    'на стоп-знаке 2 apply-data в снимке',
  );

  const journal = await readFile(join(runDir, 'stream.ndjson'), 'utf8');
  assert.ok(journal.includes('"supervisor":"stop-snapshot"'), 'записи о снимках в журнале');
  assert.equal(journal.includes('"error"'), false, 'съёмка удачная — ошибки в журнале нет');
});

test('снимок стоп-знака: неудача — ошибка в журнале, итогового каталога нет', async () => {
  const box = await sandbox('project-broken');
  await rm(join(box.projectDir, 'apply-data'), { recursive: true, force: true });
  await startedOrder(box, 'wo-1', 'project-broken');

  await supervise('wo-1', {
    workOrdersDir: box.workOrdersDir,
    forgeRoot: box.forgeRoot,
    env: env(box, { STUB_SESSION_STOP_SIGNS: '2' }),
    providerTmpDir: box.providerDir,
    heartbeatIntervalMs: 10_000,
  });

  const runDir = runDirPath(box.workOrdersDir, 'wo-1', 1);
  const journal = await readFile(join(runDir, 'stream.ndjson'), 'utf8');
  const record = journal
    .split('\n')
    .find((line) => line.includes('"supervisor":"stop-snapshot"') && line.includes('stub-q2'));
  assert.ok(record !== undefined, 'запись о неудачной съёмке в журнале');
  assert.match(record, /"error"/);
  // Ни итогового каталога, ни промежуточного.
  assert.equal(await stat(join(runDir, 'stops', 'stub-q2')).catch(() => undefined), undefined);
  assert.equal(await stat(join(runDir, 'stops', 'stub-q2.tmp')).catch(() => undefined), undefined);
  assert.deepEqual(await readdir(join(runDir, 'stops')).catch((): string[] => []), []);
});

test('остановка: сигнал завершает группу сеанса, process-exit с признаком stopped', async () => {
  const box = await sandbox('project-stop');
  await startedOrder(box, 'wo-1', 'project-stop');
  const runDir = runDirPath(box.workOrdersDir, 'wo-1', 1);

  const supervisePromise = supervise('wo-1', {
    workOrdersDir: box.workOrdersDir,
    forgeRoot: box.forgeRoot,
    env: env(box, { STUB_SESSION_NO_EXIT: '1' }),
    providerTmpDir: box.providerDir,
    heartbeatIntervalMs: 10_000,
    stopCheckIntervalMs: 40,
    stopGraceMs: 300,
  });

  const pid = await sessionGroupPid(runDir);
  await writeFile(join(runDir, 'stop.requested'), '');
  await supervisePromise;

  const journal = await readFile(join(runDir, 'stream.ndjson'), 'utf8');
  assert.ok(journal.includes('"supervisor":"stop-requested"'), 'сигнал записан');
  const exitRecord = journal
    .split('\n')
    .find((line) => line.includes('"supervisor":"process-exit"'));
  assert.ok(exitRecord !== undefined);
  assert.equal((JSON.parse(exitRecord) as { stopped?: boolean }).stopped, true, 'выход с признаком остановки');

  // Сеанс и его дочерний процесс не живут: группы больше нет.
  await waitGroupGone(pid);
});

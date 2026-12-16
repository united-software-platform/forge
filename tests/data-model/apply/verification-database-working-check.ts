// Доказательство «рабочая» (D10): учебный проект проходит цепочку Наката
// в Проверочную базу данных на службах окружения — вывод Данных наката,
// ping, prepare, Сверка 2, apply, Сверка 3 по обеим целям, clean
// и проверка пустоты. Отрицательные исходы — внутри цепочки: заранее
// созданный индекс даёт Сверке 2 код 1 с причиной, имя вне правила —
// код 2 до служб. Прогон убирает за собой созданное; недоступная служба —
// ошибка с её именем, без пропусков.

import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import pg from 'pg';
import { requireSecrets, trainingProjectDir } from '../../support/apply-training-project.ts';

const forgeRoot = resolve(import.meta.dirname, '../../..');
const DATABASE_NAME = 'forge_verification_apply_check';
const INDEX_PREFIX = 'forge_verification_apply_check_';

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

/** Запуск команды Инструмента из корня forge; сертификат службы —
 *  самоподписанный, проверку в процессе проверки отключает переменная,
 *  у Инструмента флага нет. */
function run(command: string, args: readonly string[]): Promise<RunResult> {
  return new Promise((resolveRun, reject) => {
    const child = spawn(process.execPath, [command, ...args], {
      cwd: forgeRoot,
      env: { ...process.env, NODE_TLS_REJECT_UNAUTHORIZED: '0' },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (code) => resolveRun({ code: code ?? -1, stdout, stderr }));
  });
}

/** Запуск с ожидаемым кодом; неожиданный код — ошибка с выводом команды. */
async function expectRun(command: string, args: readonly string[], expectedCode: number, step: string): Promise<RunResult> {
  const result = await run(command, args);
  if (result.code !== expectedCode) {
    fail(`${step}: ожидался код ${expectedCode}, получен ${result.code}\nstdout: ${result.stdout}\nstderr: ${result.stderr}`);
  }
  return result;
}

function pgPort(): number {
  return Number(process.env.PG_PORT ?? 5432);
}

function osPort(): number {
  return Number(process.env.OPENSEARCH_PORT ?? 9200);
}

function osHeaders(): Record<string, string> {
  const authorization =
    'Basic ' + Buffer.from(`admin:${process.env.OPENSEARCH_ADMIN_PASSWORD}`).toString('base64');
  return { 'content-type': 'application/json', authorization };
}

async function osRequest(method: 'PUT' | 'DELETE' | 'GET', indexName: string, body?: string): Promise<Response> {
  const response = await fetch(`https://127.0.0.1:${osPort()}${indexName}`, {
    method,
    headers: osHeaders(),
    body,
  });
  if (!response.ok && method !== 'DELETE') {
    fail(`OpenSearch ${method} ${indexName}: HTTP ${response.status} ${await response.text()}`);
  }
  return response;
}

async function maintenanceClient(): Promise<pg.Client> {
  const client = new pg.Client({
    host: '127.0.0.1',
    port: pgPort(),
    user: 'postgres',
    password: process.env.POSTGRES_PASSWORD,
    database: 'postgres',
  });
  try {
    await client.connect();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    fail(`Служба PostgreSQL (порт ${pgPort()}) недоступна: поднимите окружение задачей mise run env-up. Причина: ${reason}`);
  }
  return client;
}

async function dropDatabase(): Promise<void> {
  const client = await maintenanceClient();
  try {
    await client.query(`DROP DATABASE IF EXISTS ${DATABASE_NAME} WITH (FORCE)`);
  } finally {
    await client.end();
  }
}

/** База отсутствует и индексов с префиксом нет — Проверочная база данных пуста. */
async function expectEmpty(step: string): Promise<void> {
  const client = await maintenanceClient();
  try {
    const result = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [DATABASE_NAME]);
    if (result.rowCount !== 0) {
      fail(`${step}: база ${DATABASE_NAME} осталась в pg_database`);
    }
  } finally {
    await client.end();
  }
  const response = await osRequest('GET', '/_cat/indices?h=index&format=json');
  const body = (await response.json()) as { index?: unknown }[];
  const left = body
    .map((row) => row.index)
    .filter((name): name is string => typeof name === 'string')
    .filter((name) => name.startsWith(INDEX_PREFIX));
  if (left.length > 0) {
    fail(`${step}: остались индексы ${left.join(', ')}`);
  }
}

async function main(): Promise<void> {
  requireSecrets();
  const applyCli = 'src/data-model/apply/cli.ts';
  const verifyCli = 'src/data-model/verification/cli.ts';
  const projectArg = 'tests/support/project';

  const cleanup = async (): Promise<void> => {
    await dropDatabase().catch(() => undefined);
    const response = await osRequest('GET', '/_cat/indices?h=index&format=json').catch((): undefined => undefined);
    if (response === undefined || !response.ok) return;
    const body = (await response.json()) as { index?: unknown }[];
    for (const row of body) {
      if (typeof row.index === 'string' && row.index.startsWith(INDEX_PREFIX)) {
        await osRequest('DELETE', `/${encodeURIComponent(row.index)}`).catch(() => undefined);
      }
    }
  };

  try {
    // 0. Данные наката учебного проекта — материал цепочки.
    await expectRun(applyCli, [projectArg], 0, 'вывод данных наката');

    // 1. Службы доступны.
    const ping = await expectRun(applyCli, ['ping', '--database', DATABASE_NAME, '--index-prefix', INDEX_PREFIX], 0, 'ping');
    if (!ping.stdout.includes('Службы доступны: PostgreSQL') || !ping.stdout.includes('секреты заданы.')) {
      fail(`ping: итоговая строка не совпала: ${ping.stdout}`);
    }

    // 2. Имя вне правила — код 2 до служб.
    const badName = await run(applyCli, ['ping', '--database', 'orders']);
    if (badName.code !== 2 || !/имя базы данных/.test(badName.stderr)) {
      fail(`имя вне правила: ожидался код 2 и правило в stderr, получен ${badName.code}: ${badName.stderr}`);
    }

    // 3. Подготовка — пустая Проверочная база данных.
    await expectRun(applyCli, ['prepare', '--database', DATABASE_NAME, '--index-prefix', INDEX_PREFIX], 0, 'prepare');

    // 4. Заранее созданный индекс — Сверке 2 код 1 с причиной.
    await osRequest('PUT', `/${INDEX_PREFIX}dry_run`, '{"mappings":{"properties":{"id":{"type":"keyword"}}}}');
    const rejected = await run(verifyCli, [projectArg, 'check-apply-data', '--database', DATABASE_NAME, '--index-prefix', INDEX_PREFIX]);
    if (rejected.code !== 1 || !rejected.stderr.includes(`${INDEX_PREFIX}dry_run: индекс уже есть в Проверочной базе данных`)) {
      fail(`Сверка 2 с готовым индексом: ожидался код 1 и имя индекса, получен ${rejected.code}\nstderr: ${rejected.stderr}`);
    }
    await expectRun(applyCli, ['prepare', '--database', DATABASE_NAME, '--index-prefix', INDEX_PREFIX], 0, 'prepare после отрицательного исхода');

    // 5. Сверка 2 — применимы к обеим целям.
    const check = await expectRun(verifyCli, [projectArg, 'check-apply-data', '--database', DATABASE_NAME, '--index-prefix', INDEX_PREFIX], 0, 'Сверка 2');
    if (!check.stdout.includes('Сверка 2: данные наката применимы к обеим целям.')) {
      fail(`Сверка 2: нет итоговой строки применимости: ${check.stdout}`);
    }

    // 6. Накат — обе цели применены.
    const applied = await expectRun(applyCli, [projectArg, 'apply', '--database', DATABASE_NAME, '--index-prefix', INDEX_PREFIX], 0, 'Накат');
    if (!applied.stdout.includes('Данные наката применены ко всем целям')) {
      fail(`Накат: нет итоговой строки применения: ${applied.stdout}`);
    }

    // 7. Сверка 3 по обеим целям — применённое сходится с черновиком.
    const verifyPg = await expectRun(verifyCli, [projectArg, '--target', 'postgresql', '--database', DATABASE_NAME], 0, 'Сверка 3 postgresql');
    if (!verifyPg.stdout.includes('Цель postgresql: сходится')) {
      fail(`Сверка 3 postgresql: нет строки сходится: ${verifyPg.stdout}`);
    }
    const verifyOs = await expectRun(verifyCli, [projectArg, '--target', 'opensearch', '--index-prefix', INDEX_PREFIX], 0, 'Сверка 3 opensearch');
    if (!verifyOs.stdout.includes('Цель opensearch: сходится')) {
      fail(`Сверка 3 opensearch: нет строки сходится: ${verifyOs.stdout}`);
    }

    // 8. Очистка — пустая Проверочная база данных.
    await expectRun(applyCli, ['clean', '--database', DATABASE_NAME, '--index-prefix', INDEX_PREFIX], 0, 'clean');
    await expectEmpty('после clean');

    // 9. Цепочка с базовым комплектом: цель приводится к базовой Версии
    // модели, дополнения изменённого черновика применимы, Сверка 3 — код 0.
    const changedProjectArg = 'tests/support/project-changed';
    const baseKitDir = resolve(forgeRoot, 'tests/support/project/apply-data');
    await expectRun(applyCli, [changedProjectArg, '--base-kit', baseKitDir], 0, 'вывод дополнений');

    const prepared = await expectRun(
      applyCli,
      ['prepare', '--database', DATABASE_NAME, '--index-prefix', INDEX_PREFIX, '--base-kit', baseKitDir],
      0,
      'prepare с базовым комплектом',
    );
    if (!prepared.stdout.includes('Проверочная база данных приведена к базовой Версии модели')) {
      fail(`prepare с базовым комплектом: нет строки о базовой Версии модели: ${prepared.stdout}`);
    }

    const checkDelta = await expectRun(
      verifyCli,
      [changedProjectArg, 'check-apply-data', '--database', DATABASE_NAME, '--index-prefix', INDEX_PREFIX, '--base-kit', baseKitDir],
      0,
      'Сверка 2 с базовым комплектом',
    );
    if (!checkDelta.stdout.includes('цель на базовой Версии модели')) {
      fail(`Сверка 2 с базовым комплектом: нет строки о базовой Версии модели: ${checkDelta.stdout}`);
    }

    const appliedDelta = await expectRun(
      applyCli,
      [changedProjectArg, 'apply', '--database', DATABASE_NAME, '--index-prefix', INDEX_PREFIX],
      0,
      'Накат дополнений',
    );
    if (!appliedDelta.stdout.includes('mapping дополнено')) {
      fail(`Накат дополнений: нет строки о дополнении mapping: ${appliedDelta.stdout}`);
    }

    const verifyDeltaPg = await expectRun(verifyCli, [changedProjectArg, '--target', 'postgresql', '--database', DATABASE_NAME], 0, 'Сверка 3 postgresql по дополнениям');
    if (!verifyDeltaPg.stdout.includes('Цель postgresql: сходится')) {
      fail(`Сверка 3 postgresql по дополнениям: нет строки сходится: ${verifyDeltaPg.stdout}`);
    }
    const verifyDeltaOs = await expectRun(verifyCli, [changedProjectArg, '--target', 'opensearch', '--index-prefix', INDEX_PREFIX], 0, 'Сверка 3 opensearch по дополнениям');
    if (!verifyDeltaOs.stdout.includes('Цель opensearch: сходится')) {
      fail(`Сверка 3 opensearch по дополнениям: нет строки сходится: ${verifyDeltaOs.stdout}`);
    }

    // 10. Очистка — пустая Проверочная база данных.
    await expectRun(applyCli, ['clean', '--database', DATABASE_NAME, '--index-prefix', INDEX_PREFIX], 0, 'clean после дополнений');
    await expectEmpty('после clean цепочки с базовым комплектом');
  } catch (error) {
    await cleanup().catch(() => undefined);
    throw error;
  }

  console.log(
    'Проверка «рабочая» пройдена: службы доступны, база подготовлена, Сверка 2 прошла ' +
      '(в том числе с готовым индексом — код 1), данные наката применены, Сверка 3 сходится ' +
      'по обеим целям, очистка достигла пустоты, имя вне правила отвергнуто до служб. ' +
      'Цепочка с базовым комплектом: цель приведена к базовой Версии модели, дополнения ' +
      'применены, Сверка 2 и Сверка 3 по обеим целям — код 0.',
  );
}

await main();

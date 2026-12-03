// Доказательство «рабочая» Инструмента сверки (D10): накат учебной модели
// к пустым службам, сверка обеих целей с кодом 0 и точными итоговыми строками,
// внесённый дрейф и сверка с кодом 1 и отчётом ровно о внесённом, уборка
// и проверка удаления. Недоступная служба — ошибка с именем службы.
// Накат и уборка — общий модуль tests/support/apply-training-project.ts.

import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import pg from 'pg';
import {
  applyTrainingProject,
  requireSecrets,
} from '../support/apply-training-project.ts';

const forgeRoot = resolve(import.meta.dirname, '../..');
const DATABASE_NAME = 'forge_db_verify_check_pg';
const INDEX_PREFIX = 'forge_db_verify_check_';

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

/** Запускает Инструмент сверки; сертификат службы — самоподписанный,
 * проверку в процессе проверки отключает переменная, у инструмента флага нет. */
function runVerify(args: readonly string[]): Promise<RunResult> {
  return new Promise((resolveRun, reject) => {
    const child = spawn(process.execPath, ['src/db-model-verification/cli.ts', ...args], {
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

async function expectVerify(
  args: readonly string[],
  expectedCode: number,
  expectedStdout: string,
): Promise<void> {
  const result = await runVerify(args);
  if (result.code !== expectedCode) {
    fail(
      `сверка ожидала код ${expectedCode}, получила ${result.code}\nstderr: ${result.stderr}`,
    );
  }
  if (result.stdout !== expectedStdout) {
    fail(`stdout сверки не совпал:\n--- получен ---\n${result.stdout}--- ожидался ---\n${expectedStdout}`);
  }
}

async function pgExec(sql: string): Promise<void> {
  const client = new pg.Client({
    host: '127.0.0.1',
    port: Number(process.env.PG_PORT ?? 5432),
    user: 'postgres',
    password: process.env.POSTGRES_PASSWORD,
    database: DATABASE_NAME,
  });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

function osBase(): string {
  return `https://127.0.0.1:${Number(process.env.OPENSEARCH_PORT ?? 9200)}`;
}

function osHeaders(): Record<string, string> {
  const authorization =
    'Basic ' + Buffer.from(`admin:${process.env.OPENSEARCH_ADMIN_PASSWORD}`).toString('base64');
  return { 'content-type': 'application/json', authorization };
}

async function osRequest(
  method: 'PUT' | 'DELETE',
  indexName: string,
  body?: string,
): Promise<void> {
  const response = await fetch(`${osBase()}/${indexName}`, {
    method,
    headers: osHeaders(),
    body,
  });
  if (!response.ok) {
    fail(`OpenSearch ${method} ${indexName}: HTTP ${response.status} ${await response.text()}`);
  }
}

async function main(): Promise<void> {
  requireSecrets();

  const applied = await applyTrainingProject({
    databaseName: DATABASE_NAME,
    indexPrefix: INDEX_PREFIX,
  });

  const projectArg = 'tests/apply-data-output/project';
  const pgArgs = [projectArg, '--target', 'postgresql', '--database', DATABASE_NAME];
  const osArgs = [projectArg, '--target', 'opensearch', '--index-prefix', INDEX_PREFIX];

  try {
    // 1. Верный накат сходится по обеим целям.
    await expectVerify(pgArgs, 0, 'Цель postgresql: сходится\n');
    await expectVerify(osArgs, 0, 'Цель opensearch: сходится\n');

    // 2. Внесённый дрейф: в PostgreSQL убрана колонка и добавлена таблица,
    //    в OpenSearch пересоздан индекс order с status типа integer и удалён customer.
    await pgExec('ALTER TABLE customer DROP COLUMN note');
    await pgExec('CREATE TABLE audit_log (id uuid)');

    const orderIndex = `${INDEX_PREFIX}order`;
    const orderMapping = JSON.parse(
      applied.files.get('opensearch/order.json') as string,
    ) as { mappings: { properties: Record<string, unknown> } };
    orderMapping.mappings.properties.status = { type: 'integer' };
    await osRequest('DELETE', orderIndex);
    await osRequest('PUT', orderIndex, JSON.stringify(orderMapping));
    await osRequest('DELETE', `${INDEX_PREFIX}customer`);

    // 3. Сверка находит ровно внесённое.
    await expectVerify(
      pgArgs,
      1,
      [
        'audit_log: Сущность — есть в базе, нет в черновике',
        'customer.note: Атрибут — нет в базе (в черновике string, допускает NULL)',
        'Цель postgresql: расхождений 2',
        '',
      ].join('\n'),
    );
    await expectVerify(
      osArgs,
      1,
      [
        'customer: Сущность — нет в базе',
        'order.status: тип расходится (в черновике enum order_status, в базе integer)',
        'Цель opensearch: расхождений 2',
        '',
      ].join('\n'),
    );
  } finally {
    await applied.cleanup();
  }

  console.log('Проверка «рабочая» сверки пройдена: верный накат сходится, дрейф найден, созданное удалено.');
}

await main();

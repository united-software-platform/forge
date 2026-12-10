// Доказательство «рабочая» комплекта Данных наката: комплект из учебного
// проекта копируется во временный каталог вне forge, его apply.sh накатывает
// на пустые базу forge_verification_kit и индексы с префиксом
// forge_verification_kit_, Сверка 3 по обеим целям даёт код 0, строк
// databasechangelog столько же, сколько файлов changeset; пароль аргументом —
// код 2 и ничего не применено. Прогон убирает за собой созданное.

import { spawn } from 'node:child_process';
import { chmod, cp, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import pg from 'pg';
import { requireSecrets, runOutputTool, trainingProjectDir } from '../../support/apply-training-project.ts';

const forgeRoot = resolve(import.meta.dirname, '../../..');
const DATABASE_NAME = 'forge_verification_kit';
const INDEX_PREFIX = 'forge_verification_kit_';

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function pgPort(): number {
  return Number(process.env.PG_PORT ?? 5432);
}

function osPort(): number {
  return Number(process.env.OPENSEARCH_PORT ?? 9200);
}

function pgConfig(database: string): pg.ClientConfig {
  return {
    host: '127.0.0.1',
    port: pgPort(),
    user: 'postgres',
    password: process.env.POSTGRES_PASSWORD,
    database,
  };
}

async function maintenanceQuery(sql: string): Promise<void> {
  const client = new pg.Client(pgConfig('postgres'));
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

function run(command: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolveRun, reject) => {
    const child = spawn(command, args, { cwd, env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (code) => resolveRun({ code: code ?? -1, stdout, stderr }));
  });
}

/** Окружение потребителя для сценария наката комплекта. */
function consumerEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    KIT_PG_HOST: '127.0.0.1',
    KIT_PG_PORT: String(pgPort()),
    KIT_PG_DATABASE: DATABASE_NAME,
    KIT_PG_USER: 'postgres',
    LIQUIBASE_COMMAND_PASSWORD: process.env.POSTGRES_PASSWORD,
    KIT_OPENSEARCH_URL: `https://127.0.0.1:${osPort()}`,
    KIT_OPENSEARCH_PREFIX: INDEX_PREFIX,
    KIT_OPENSEARCH_USER: 'admin',
    KIT_OPENSEARCH_PASSWORD: process.env.OPENSEARCH_ADMIN_PASSWORD,
    KIT_OPENSEARCH_INSECURE_TLS: 'true',
  };
}

async function countTableRows(database: string, table: string): Promise<number> {
  const client = new pg.Client(pgConfig(database));
  await client.connect();
  try {
    const result = await client.query<{ rows: number }>(`SELECT count(*)::int AS rows FROM ${table}`);
    return result.rows[0].rows;
  } finally {
    await client.end();
  }
}

async function publicTableCount(database: string): Promise<number> {
  const client = new pg.Client(pgConfig(database));
  await client.connect();
  try {
    const result = await client.query<{ rows: number }>(
      "SELECT count(*)::int AS rows FROM information_schema.tables WHERE table_schema = 'public'",
    );
    return result.rows[0].rows;
  } finally {
    await client.end();
  }
}

/** Имена индексов комплекта: префикс потребителя и имя Index JSON без .json. */
async function kitIndexNames(kitDir: string): Promise<string[]> {
  const names = await readdir(join(kitDir, 'opensearch'));
  return names.filter((name) => name.endsWith('.json')).map((name) => `${INDEX_PREFIX}${name.replace(/\.json$/, '')}`).sort();
}

/** Файлы changeset комплекта — SQL в каталогах видов объектов. */
async function kitChangesetCount(kitDir: string): Promise<number> {
  let count = 0;
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        await walk(join(dir, entry.name));
      } else if (dir.includes('objects') && entry.name.endsWith('.sql')) {
        count += 1;
      }
    }
  };
  await walk(join(kitDir, 'changelogs', 'objects'));
  return count;
}

async function main(): Promise<void> {
  requireSecrets();

  // 1. Свежие Данные наката учебного проекта и комплект из них.
  await runOutputTool(trainingProjectDir);
  const exported = await mkdtemp(join(tmpdir(), 'forge-kit-export-'));
  const exportRun = await run(
    process.execPath,
    ['src/data-model/apply/cli.ts', trainingProjectDir, 'export', '--dest', exported],
    forgeRoot,
    process.env,
  );
  if (exportRun.code !== 0) {
    fail(`экспорт комплекта завершился кодом ${exportRun.code}: ${exportRun.stderr}`);
  }

  // 2. Копия комплекта вне forge — как её получает потребитель.
  const consumerDir = await mkdtemp(join(tmpdir(), 'forge-kit-consumer-'));
  await cp(exported, join(consumerDir, 'kit'), { recursive: true });
  const kitDir = join(consumerDir, 'kit');
  await chmod(join(kitDir, 'apply.sh'), 0o755);

  const indexNames = await kitIndexNames(kitDir);
  const changesetCount = await kitChangesetCount(kitDir);
  if (indexNames.length === 0 || changesetCount === 0) {
    fail('комплект без Index JSON или без файлов changeset — проверка пройдена зря');
  }

  // 3. Пустая база; пароль аргументом — код 2 и ничего не применено.
  await maintenanceQuery(`DROP DATABASE IF EXISTS ${DATABASE_NAME} WITH (FORCE)`);
  await maintenanceQuery(`CREATE DATABASE ${DATABASE_NAME}`);

  const withPasswordArg = await run('./apply.sh', ['--password=secret'], kitDir, consumerEnv());
  if (withPasswordArg.code !== 2) {
    fail(`пароль аргументом: ожидался код 2, получен ${withPasswordArg.code}\nstderr: ${withPasswordArg.stderr}`);
  }
  if (!withPasswordArg.stderr.includes('переменной окружения')) {
    fail(`пароль аргументом: сообщение не называет переменную окружения: ${withPasswordArg.stderr}`);
  }
  if ((await publicTableCount(DATABASE_NAME)) !== 0) {
    fail('пароль аргументом: в базе что-то применено');
  }

  // 4. Накат комплекта на пустые цели.
  const applyRun = await run('./apply.sh', [], kitDir, consumerEnv());
  if (applyRun.code !== 0) {
    fail(`apply.sh завершился кодом ${applyRun.code}\nstdout: ${applyRun.stdout}\nstderr: ${applyRun.stderr}`);
  }

  // 5. Строк databasechangelog столько же, сколько файлов changeset.
  const changelogRows = await countTableRows(DATABASE_NAME, 'databasechangelog');
  if (changelogRows !== changesetCount) {
    fail(`строк databasechangelog ${changelogRows}, а файлов changeset ${changesetCount}`);
  }

  // 6. Сверка 3 по обеим целям — код 0.
  const verify = async (targetArgs: readonly string[], title: string): Promise<void> => {
    const result = await run(
      process.execPath,
      ['src/data-model/verification/cli.ts', trainingProjectDir, ...targetArgs],
      forgeRoot,
      { ...process.env, NODE_TLS_REJECT_UNAUTHORIZED: '0' },
    );
    if (result.code !== 0) {
      fail(`Сверка 3 (${title}) дала код ${result.code}: ${result.stdout}${result.stderr}`);
    }
  };
  try {
    await verify(['--target', 'postgresql', '--database', DATABASE_NAME], 'реляционная цель');
    await verify(['--target', 'opensearch', '--index-prefix', INDEX_PREFIX], 'поисковая цель');
  } catch (error) {
    if (error instanceof TypeError) {
      fail(`Служба OpenSearch (порт ${osPort()}) недоступна: поднимите окружение задачей mise run env-up. Причина: ${error.message}`);
    }
    throw error;
  }

  // 7. Уборка: база и индексы удалены.
  await maintenanceQuery(`DROP DATABASE IF EXISTS ${DATABASE_NAME} WITH (FORCE)`);
  const authorization =
    'Basic ' + Buffer.from(`admin:${process.env.OPENSEARCH_ADMIN_PASSWORD}`).toString('base64');
  for (const indexName of indexNames) {
    await fetch(`https://127.0.0.1:${osPort()}/${indexName}`, {
      method: 'DELETE',
      headers: { authorization },
    }).catch(() => undefined);
  }
  for (const indexName of indexNames) {
    const response = await fetch(`https://127.0.0.1:${osPort()}/${indexName}`, {
      headers: { authorization },
    });
    if (response.status !== 404) {
      fail(`индекс ${indexName} не удалён после проверки`);
    }
  }

  await rm(consumerDir, { recursive: true, force: true });
  await rm(exported, { recursive: true, force: true });

  console.log(
    `Проверка «рабочая» комплекта пройдена: apply.sh накатил ${changesetCount} changeset и ${indexNames.length} индексов из копии вне forge, Сверка 3 по обеим целям — код 0, пароль аргументом отклонён, созданное удалено.`,
  );
}

await main();

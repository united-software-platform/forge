// Доказательство «рабочая» (D12): выведенные данные наката учебного проекта
// применяются к пустым PostgreSQL и OpenSearch — службам окружения, — прогон
// убирает за собой созданное, повторный вывод совпадает с первым побайтно.
// Недоступная служба — ошибка с именем службы, без пропусков.

import { spawn } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import pg from 'pg';

const forgeRoot = resolve(import.meta.dirname, '../..');
const projectDir = join(forgeRoot, 'tests/apply-data-output/project');
const applyDataDir = join(projectDir, 'apply-data');
const DB_PREFIX = 'forge_apply_data_check_';
const INDEX_PREFIX = 'forge_apply_data_check_';
const databaseName = `${DB_PREFIX}lb`;

const PG_PORT = Number(process.env.PG_PORT ?? 5432);
const OPENSEARCH_PORT = Number(process.env.OPENSEARCH_PORT ?? 9200);
const PG_PASSWORD = process.env.POSTGRES_PASSWORD;
const OPENSEARCH_ADMIN_PASSWORD = process.env.OPENSEARCH_ADMIN_PASSWORD;

// Служба окружения отвечает по HTTPS с самоподписанным сертификатом:
// проверка — локальный тест, валидацию сертификата в её процессе отключаем.
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

async function main(): Promise<void> {
  if (PG_PASSWORD === undefined || PG_PASSWORD === '') {
    fail('Секретная переменная POSTGRES_PASSWORD не задана: подключите .env workspace (ENV-005)');
  }
  if (OPENSEARCH_ADMIN_PASSWORD === undefined || OPENSEARCH_ADMIN_PASSWORD === '') {
    fail('Секретная переменная OPENSEARCH_ADMIN_PASSWORD не задана: подключите .env workspace (ENV-005)');
  }

  // 1. Первый вывод и его содержимое.
  const firstFiles = await runOutput();
  // 2. Повторный вывод: те же файлы байт в байт.
  const secondFiles = await runOutput();
  for (const [path, content] of firstFiles) {
    if (secondFiles.get(path) !== content) {
      fail(`Повторный вывод отличается: ${path}`);
    }
  }

  // 3. PostgreSQL: пустая база с префиксом, liquibase update, удаление базы.
  await checkPostgresql(firstFiles);

  // 4. OpenSearch: индексы с префиксом запросами PUT, удаление.
  await checkOpensearch(firstFiles);

  console.log('Проверка «рабочая» пройдена: миграция и схемы применены, созданное удалено.');
}

/** Запускает Инструмент вывода и возвращает файлы результата. */
async function runOutput(): Promise<Map<string, string>> {
  const code = await new Promise<number>((resolveCode) => {
    const child = spawn(process.execPath, ['src/apply-data-output/cli.ts', projectDir], {
      cwd: forgeRoot,
      stdio: 'inherit',
    });
    child.on('error', fail);
    child.on('close', (c) => resolveCode(c ?? -1));
  });
  if (code !== 0) {
    fail(`Инструмент вывода завершился кодом ${code}`);
  }
  const files = new Map<string, string>();
  for (const dir of ['postgresql', 'opensearch']) {
    const entries = await readdir(join(applyDataDir, dir));
    for (const entry of entries) {
      files.set(
        `${dir}/${entry}`,
        await readFile(join(applyDataDir, dir, entry), 'utf8'),
      );
    }
  }
  if (!files.has('postgresql/changelog.yaml')) {
    fail('В результате нет postgresql/changelog.yaml');
  }
  return files;
}

interface PostgresConfig {
  host: string;
  port: number;
  user: string;
  password: string;
}

async function connectMaintenance(config: PostgresConfig) {
  try {
    const client = new pg.Client({ ...config, database: 'postgres' });
    await client.connect();
    return client;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    fail(
      `Служба PostgreSQL (порт ${config.port}) недоступна: поднимите окружение задачей mise run env-up. Причина: ${reason}`,
    );
  }
}

async function checkPostgresql(files: Map<string, string>): Promise<void> {
  const config: PostgresConfig = {
    host: '127.0.0.1',
    port: PG_PORT,
    user: 'postgres',
    password: PG_PASSWORD as string,
  };

  const client = await connectMaintenance(config);
  try {
    await client.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
    await client.query(`CREATE DATABASE ${databaseName}`);
  } finally {
    await client.end();
  }

  try {
    const url = `jdbc:postgresql://${config.host}:${config.port}/${databaseName}`;
    // Liquibase 5 разрешает changelog-file относительно каталога запуска.
    const changelogFile = relative(
      forgeRoot,
      join(applyDataDir, 'postgresql/changelog.yaml'),
    );
    const code = await new Promise<number>((resolveCode) => {
      const child = spawn(
        'liquibase',
        [
          'update',
          `--changelog-file=${changelogFile}`,
          `--url=${url}`,
          `--username=${config.user}`,
          `--password=${config.password}`,
        ],
        { cwd: forgeRoot, stdio: 'inherit' },
      );
      child.on('error', (error) =>
        fail(`Не удалось запустить liquibase: ${(error as Error).message}`),
      );
      child.on('close', (c) => resolveCode(c ?? -1));
    });
    if (code !== 0) {
      fail(`liquibase update завершился кодом ${code} — миграция не рабочая`);
    }
  } finally {
    const cleanup = await connectMaintenance(config);
    try {
      await cleanup.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
    } finally {
      await cleanup.end();
    }
  }
  void files;
}

async function checkOpensearch(files: Map<string, string>): Promise<void> {
  const base = `https://127.0.0.1:${OPENSEARCH_PORT}`;
  const authorization =
    'Basic ' + Buffer.from(`admin:${OPENSEARCH_ADMIN_PASSWORD}`).toString('base64');
  const headers = { 'content-type': 'application/json', authorization };
  const created: string[] = [];

  try {
    for (const [path, content] of files) {
      if (!path.startsWith('opensearch/')) continue;
      const bareName = path.replace(/^opensearch\//, '').replace(/\.json$/, '');
      const indexName = `${INDEX_PREFIX}${bareName}`;
      const response = await fetch(`${base}/${indexName}`, {
        method: 'PUT',
        headers,
        body: content,
      });
      if (!response.ok) {
        fail(
          `Схема индекса ${indexName} не применилась: HTTP ${response.status} ${await response.text()}`,
        );
      }
      created.push(indexName);
    }
    if (created.length === 0) {
      fail('Ни один Index JSON не применён — проверка пройдена зря');
    }
  } catch (error) {
    if (error instanceof TypeError) {
      fail(
        `Служба OpenSearch (порт ${OPENSEARCH_PORT}) недоступна: поднимите окружение задачей mise run env-up. Причина: ${error.message}`,
      );
    }
    throw error;
  } finally {
    for (const indexName of created) {
      await fetch(`${base}/${indexName}`, { method: 'DELETE', headers }).catch(
        () => undefined,
      );
    }
  }

  // Созданное проверкой удалено.
  for (const indexName of created) {
    const response = await fetch(`${base}/${indexName}`, { headers });
    if (response.status !== 404) {
      fail(`Индекс ${indexName} не удалён после проверки`);
    }
  }
}

await main();

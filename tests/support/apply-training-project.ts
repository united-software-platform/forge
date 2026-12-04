// Общий модуль тестов: применение Данных наката учебного проекта к службам
// окружения (D10) — запуск Инструмента вывода, liquibase update в пустую базу
// PostgreSQL и PUT индексов OpenSearch с префиксом проверки; уборка удаляет
// созданное и проверяет удаление. Недоступная служба — ошибка с именем службы,
// без пропусков.

import { spawn } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import pg from 'pg';

const forgeRoot = resolve(import.meta.dirname, '../..');

/** Учебный проект решения о Выводе данных наката — каталог по умолчанию. */
export const trainingProjectDir = join(forgeRoot, 'tests/apply-data-output/project');

// Служба OpenSearch окружения отвечает по HTTPS с самоподписанным сертификатом:
// проверка — локальный тест, валидацию сертификата в её процессе отключаем.
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

export function requireSecrets(): void {
  if (!process.env.POSTGRES_PASSWORD) {
    fail('Секретная переменная POSTGRES_PASSWORD не задана: подключите .env workspace (ENV-005)');
  }
  if (!process.env.OPENSEARCH_ADMIN_PASSWORD) {
    fail('Секретная переменная OPENSEARCH_ADMIN_PASSWORD не задана: подключите .env workspace (ENV-005)');
  }
}

/** Запускает Инструмент вывода заданного проекта и возвращает файлы результата. */
export async function runOutputTool(projectDir: string): Promise<Map<string, string>> {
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
  const applyDataDir = join(projectDir, 'apply-data');
  const files = new Map<string, string>();
  for (const dir of ['postgresql', 'opensearch']) {
    for (const entry of await readdir(join(applyDataDir, dir))) {
      files.set(`${dir}/${entry}`, await readFile(join(applyDataDir, dir, entry), 'utf8'));
    }
  }
  if (!files.has('postgresql/changelog.yaml')) {
    fail('В результате нет postgresql/changelog.yaml');
  }
  return files;
}

function pgPort(): number {
  return Number(process.env.PG_PORT ?? 5432);
}

function osPort(): number {
  return Number(process.env.OPENSEARCH_PORT ?? 9200);
}

interface PgConfig {
  host: string;
  port: number;
  user: string;
  password: string | undefined;
}

async function connectMaintenance(config: PgConfig) {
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

function osHeaders(): Record<string, string> {
  const authorization =
    'Basic ' + Buffer.from(`admin:${process.env.OPENSEARCH_ADMIN_PASSWORD}`).toString('base64');
  return { 'content-type': 'application/json', authorization };
}

export interface AppliedTrainingProject {
  /** Выведенные файлы: путь относительно apply-data/ -> содержимое. */
  readonly files: ReadonlyMap<string, string>;
  readonly databaseName: string;
  readonly indexNames: readonly string[];
  /** Убирает созданное и проверяет удаление индексов. */
  cleanup(): Promise<void>;
}

/** Применяет Данные наката проекта к пустым службам окружения; каталог проекта — необязательный, по умолчанию учебный. */
export async function applyTrainingProject(options: {
  readonly databaseName: string;
  readonly indexPrefix: string;
  readonly projectDir?: string;
}): Promise<AppliedTrainingProject> {
  const projectDir = options.projectDir ?? trainingProjectDir;
  const applyDataDir = join(projectDir, 'apply-data');
  const files = await runOutputTool(projectDir);
  const config: PgConfig = {
    host: '127.0.0.1',
    port: pgPort(),
    user: 'postgres',
    password: process.env.POSTGRES_PASSWORD,
  };

  let setup = await connectMaintenance(config);
  try {
    await setup.query(`DROP DATABASE IF EXISTS ${options.databaseName} WITH (FORCE)`);
    await setup.query(`CREATE DATABASE ${options.databaseName}`);
  } finally {
    await setup.end();
  }

  const created: string[] = [];
  const cleanup = async (): Promise<void> => {
    const drop = await connectMaintenance(config);
    try {
      await drop.query(`DROP DATABASE IF EXISTS ${options.databaseName} WITH (FORCE)`);
    } finally {
      await drop.end();
    }
    const headers = osHeaders();
    for (const indexName of created) {
      await fetch(`https://127.0.0.1:${osPort()}/${indexName}`, {
        method: 'DELETE',
        headers,
      }).catch(() => undefined);
    }
    for (const indexName of created) {
      const response = await fetch(`https://127.0.0.1:${osPort()}/${indexName}`, { headers });
      if (response.status !== 404) {
        fail(`Индекс ${indexName} не удалён после проверки`);
      }
    }
  };

  try {
    // Liquibase 5 разрешает changelog-file относительно каталога запуска.
    const changelogFile = relative(forgeRoot, join(applyDataDir, 'postgresql/changelog.yaml'));
    const code = await new Promise<number>((resolveCode) => {
      const child = spawn(
        'liquibase',
        [
          'update',
          `--changelog-file=${changelogFile}`,
          `--url=jdbc:postgresql://${config.host}:${config.port}/${options.databaseName}`,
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

    const headers = osHeaders();
    try {
      for (const [path, content] of files) {
        if (!path.startsWith('opensearch/')) continue;
        const indexName = `${options.indexPrefix}${path.replace(/^opensearch\//, '').replace(/\.json$/, '')}`;
        const response = await fetch(`https://127.0.0.1:${osPort()}/${indexName}`, {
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
          `Служба OpenSearch (порт ${osPort()}) недоступна: поднимите окружение задачей mise run env-up. Причина: ${error.message}`,
        );
      }
      throw error;
    }
  } catch (error) {
    await cleanup().catch(() => undefined);
    throw error;
  }

  return { files, databaseName: options.databaseName, indexNames: created, cleanup };
}

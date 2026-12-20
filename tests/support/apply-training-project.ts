// Общий модуль тестов: применение Данных наката учебного проекта к службам
// окружения (D10) — запуск Инструмента вывода, liquibase update по корневому
// changelog в пустую базу PostgreSQL, откат всех changeset с проверкой, что
// созданное исчезло, и повторный накат; PUT индексов OpenSearch с префиксом
// проверки; уборка удаляет созданное и проверяет удаление. Недоступная служба —
// ошибка с именем службы, без пропусков. Здесь же приём сравнения выводов
// с точностью до отметки времени — им пользуются доказательства «рабочая»
// вывода и формирования.

import { spawn } from 'node:child_process';
import { cp, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import pg from 'pg';

const forgeRoot = resolve(import.meta.dirname, '../..');

/** Учебный проект решения о Выводе данных наката — каталог по умолчанию. */
export const trainingProjectDir = join(forgeRoot, 'tests/support/project');

/** Копия учебного проекта без forge.yaml и без прежнего вывода: конфигурация
 *  целей упразднена, доказательства строят учебную модель без файла. */
export async function copyProjectWithoutConfig(target: string, source: string): Promise<void> {
  await rm(target, { recursive: true, force: true });
  await mkdir(dirname(target), { recursive: true });
  await cp(source, target, {
    recursive: true,
    filter: (path) => !path.endsWith('/forge.yaml') && !path.endsWith('/apply-data'),
  });
}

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

/** Читает каталог рекурсивно: относительные пути с прямыми слешами -> содержимое. */
async function readDirTree(root: string, prefix: string, files: Map<string, string>): Promise<void> {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      await readDirTree(join(root, entry.name), `${prefix}${entry.name}/`, files);
    } else {
      files.set(`${prefix}${entry.name}`, await readFile(join(root, entry.name), 'utf8'));
    }
  }
}

/** Запускает Инструмент вывода заданного проекта и возвращает файлы результата: changelogs/ рекурсивно, opensearch/<имя>.json. */
export async function runOutputTool(projectDir: string, extraArgs: readonly string[] = []): Promise<Map<string, string>> {
  const code = await new Promise<number>((resolveCode) => {
    const child = spawn(process.execPath, ['src/data-model/apply/cli.ts', projectDir, ...extraArgs], {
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
  await readDirTree(join(applyDataDir, 'changelogs'), 'changelogs/', files);
  const opensearchDir = join(applyDataDir, 'opensearch');
  if (await readdir(opensearchDir).then(() => true, () => false)) {
    await readDirTree(opensearchDir, 'opensearch/', files);
  }
  const mappingDir = join(applyDataDir, 'opensearch-mapping');
  if (await readdir(mappingDir).then(() => true, () => false)) {
    await readDirTree(mappingDir, 'opensearch-mapping/', files);
  }
  if (!files.has('changelogs/root-changelog.xml')) {
    fail('В результате нет changelogs/root-changelog.xml');
  }
  return files;
}

/** Читает apply-data/ каталога комплекта: changelogs/, opensearch/ и
 *  opensearch-mapping/ — базовый комплект для вывода дополнений. */
export async function readKitTree(kitDir: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  await readDirTree(kitDir, '', files);
  return files;
}

/** Файлы changeset — SQL в каталогах видов объектов, по алфавиту пути. */
export function changesetFilePaths(files: ReadonlyMap<string, string>): string[] {
  return [...files.keys()]
    .filter((path) => path.startsWith('changelogs/objects/') && path.endsWith('.sql'))
    .sort();
}

/** Приём сравнения с точностью до отметки времени (решение 10): 14 цифр после Version заменяются одним значением — в пути и содержимом. */
export function normalizeVersionTimestamps(files: ReadonlyMap<string, string>): Map<string, string> {
  const stamp = /Version\d{14}/g;
  const normalized = new Map<string, string>();
  for (const [path, content] of files) {
    normalized.set(
      path.replaceAll(stamp, 'Version<отметка>'),
      content.replaceAll(stamp, 'Version<отметка>'),
    );
  }
  return normalized;
}

/** Сравнивает два набора файлов с точностью до отметки времени; расхождение — ошибка. */
export function expectEqualUpToTimestamps(
  left: ReadonlyMap<string, string>,
  right: ReadonlyMap<string, string>,
  leftTitle: string,
  rightTitle: string,
): void {
  const a = normalizeVersionTimestamps(left);
  const b = normalizeVersionTimestamps(right);
  const problems: string[] = [];
  for (const path of new Set([...a.keys(), ...b.keys()])) {
    if (!b.has(path)) {
      problems.push(`есть только в ${leftTitle}: ${path}`);
    } else if (!a.has(path)) {
      problems.push(`есть только в ${rightTitle}: ${path}`);
    } else if (a.get(path) !== b.get(path)) {
      problems.push(`содержимое отличается: ${path}`);
    }
  }
  if (problems.length > 0) {
    fail(problems.join('\n'));
  }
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

/** Запускает Liquibase из корня forge: пакеты PostgreSQL лежат в liquibase_libs корня. */
function runLiquibase(
  args: readonly string[],
  config: PgConfig,
  databaseName: string,
): Promise<number> {
  return new Promise((resolveCode) => {
    const child = spawn(
      'liquibase',
      [
        ...args,
        `--url=jdbc:postgresql://${config.host}:${config.port}/${databaseName}`,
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
}

/** Убеждается, что созданное накатом исчезло после отката: в схеме public нет таблиц (кроме databasechangelog*) и типов enum — схема public постоянна. */
async function expectDatabaseEmpty(databaseName: string, config: PgConfig): Promise<void> {
  const client = new pg.Client({ ...config, database: databaseName });
  await client.connect();
  try {
    const tables = await client.query(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name NOT LIKE 'databasechangelog%'",
    );
    const enums = await client.query(
      "SELECT t.typname FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE t.typtype = 'e' AND n.nspname = 'public'",
    );
    if (tables.rowCount !== 0 || enums.rowCount !== 0) {
      const left = [
        ...tables.rows.map((row: { table_name: string }) => `таблица ${row.table_name}`),
        ...enums.rows.map((row: { typname: string }) => `тип ${row.typname}`),
      ];
      fail(`После отката осталось созданное: ${left.join(', ')}`);
    }
  } finally {
    await client.end();
  }
}

function osHeaders(): Record<string, string> {
  const authorization =
    'Basic ' + Buffer.from(`admin:${process.env.OPENSEARCH_ADMIN_PASSWORD}`).toString('base64');
  return { 'content-type': 'application/json', authorization };
}

/** Запускает Liquibase update по произвольному корневому changelog — путь
 *  абсолютный; возвращает код завершения. */
export function runLiquibaseUpdate(
  changelogAbsPath: string,
  databaseName: string,
  command: 'update' | 'rollback-count' = 'update',
  count?: number,
): Promise<number> {
  const args = [command, `--changelog-file=${relative(forgeRoot, changelogAbsPath)}`];
  if (command === 'rollback-count' && count !== undefined) {
    args.push(`--count=${count}`);
  }
  return runLiquibase(
    args,
    { host: '127.0.0.1', port: pgPort(), user: 'postgres', password: process.env.POSTGRES_PASSWORD },
    databaseName,
  );
}

/** Пересоздаёт пустую базу PostgreSQL с именем проверки. */
export async function recreateDatabase(databaseName: string): Promise<void> {
  const config: PgConfig = { host: '127.0.0.1', port: pgPort(), user: 'postgres', password: process.env.POSTGRES_PASSWORD };
  const setup = await connectMaintenance(config);
  try {
    await setup.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
    await setup.query(`CREATE DATABASE ${databaseName}`);
  } finally {
    await setup.end();
  }
}

/** Удаляет базу PostgreSQL с именем проверки. */
export async function dropDatabase(databaseName: string): Promise<void> {
  const config: PgConfig = { host: '127.0.0.1', port: pgPort(), user: 'postgres', password: process.env.POSTGRES_PASSWORD };
  const drop = await connectMaintenance(config);
  try {
    await drop.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
  } finally {
    await drop.end();
  }
}

/** PUT отсутствующего индекса и дополнение mapping — файлы opensearch/
 *  и opensearch-mapping/. Существующий индекс пропускается — как сценарий
 *  комплекта: HEAD, затем PUT только отсутствующего. */
export async function putIndices(
  files: ReadonlyMap<string, string>,
  indexPrefix: string,
): Promise<string[]> {
  const created: string[] = [];
  for (const [path, content] of files) {
    const headers = osHeaders();
    const base = path.replace(/\.json$/, '').split('/').pop() ?? '';
    const indexName = `${indexPrefix}${base}`;
    if (path.startsWith('opensearch/')) {
      const head = await fetch(`https://127.0.0.1:${osPort()}/${indexName}`, { method: 'HEAD', headers });
      if (head.status === 200) {
        continue;
      }
      if (head.status !== 404) {
        fail(`Проверка индекса ${indexName} дала HTTP ${head.status}`);
      }
      const response = await fetch(`https://127.0.0.1:${osPort()}/${indexName}`, {
        method: 'PUT',
        headers,
        body: content,
      });
      if (!response.ok) {
        fail(`Схема индекса ${indexName} не применилась: HTTP ${response.status} ${await response.text()}`);
      }
      created.push(indexName);
    } else if (path.startsWith('opensearch-mapping/')) {
      const response = await fetch(`https://127.0.0.1:${osPort()}/${indexName}/_mapping`, {
        method: 'PUT',
        headers,
        body: content,
      });
      if (!response.ok) {
        fail(`Дополнение mapping индекса ${indexName} не применилось: HTTP ${response.status} ${await response.text()}`);
      }
    }
  }
  return created;
}

/** Удаляет индексы OpenSearch проверки. */
export async function dropIndices(indexNames: readonly string[]): Promise<void> {
  const headers = osHeaders();
  for (const indexName of indexNames) {
    await fetch(`https://127.0.0.1:${osPort()}/${indexName}`, { method: 'DELETE', headers }).catch(() => undefined);
  }
}

/** Убирает остатки аварийных прогонов: все индексы с префиксом проверки. */
export async function dropIndicesWithPrefix(indexPrefix: string): Promise<void> {
  const headers = osHeaders();
  const response = await fetch(`https://127.0.0.1:${osPort()}/_cat/indices?h=index&format=json`, { headers });
  if (!response.ok) {
    fail(`OpenSearch не отдал перечень индексов: HTTP ${response.status}`);
  }
  const body = (await response.json()) as { index?: unknown }[];
  const names = body
    .map((row) => row.index)
    .filter((name): name is string => typeof name === 'string')
    .filter((name) => name.startsWith(indexPrefix));
  await dropIndices(names);
}

/** Запускает Инструмент Сверки 3 по цели; возвращает код завершения. */
export function runDbVerifyTool(
  projectDir: string,
  target: 'postgresql' | 'opensearch',
  options: { readonly database?: string; readonly indexPrefix?: string },
): Promise<number> {
  const args = ['src/data-model/verification/cli.ts', projectDir, '--target', target];
  if (options.database !== undefined) {
    args.push('--database', options.database);
  }
  if (options.indexPrefix !== undefined) {
    args.push('--index-prefix', options.indexPrefix);
  }
  return new Promise((resolveCode) => {
    const child = spawn(process.execPath, args, { cwd: forgeRoot, stdio: 'inherit' });
    child.on('error', fail);
    child.on('close', (c) => resolveCode(c ?? -1));
  });
}

/** Значения типа enum в базе — по enumsortorder; для сверки порядка. */
export async function enumValues(databaseName: string, typeName: string): Promise<string[]> {
  const client = new pg.Client({
    host: '127.0.0.1',
    port: pgPort(),
    user: 'postgres',
    password: process.env.POSTGRES_PASSWORD,
    database: databaseName,
  });
  await client.connect();
  try {
    const result = await client.query<{ enumlabel: string }>(
      'SELECT e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = $1 ORDER BY e.enumsortorder',
      [typeName],
    );
    return result.rows.map((row) => row.enumlabel);
  } finally {
    await client.end();
  }
}

export interface AppliedTrainingProject {
  /** Выведенные файлы: путь относительно apply-data/ -> содержимое. */
  readonly files: ReadonlyMap<string, string>;
  readonly databaseName: string;
  readonly indexNames: readonly string[];
  /** Убирает созданное и проверяет удаление индексов. */
  cleanup(): Promise<void>;
}

/** Применяет Данные наката проекта к пустым службам окружения: накат, откат всех changeset, проверка пустоты и повторный накат; каталог проекта — необязательный, по умолчанию учебный. */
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
    // Liquibase 5 разрешает changelog-file относительно каталога запуска; корень
    // changelog подключает каталоги объектов относительно себя.
    const changelogFile = relative(forgeRoot, join(applyDataDir, 'changelogs/root-changelog.xml'));
    const changesetCount = changesetFilePaths(files).length;
    const update = async (step: string): Promise<void> => {
      const code = await runLiquibase(['update', `--changelog-file=${changelogFile}`], config, options.databaseName);
      if (code !== 0) {
        fail(`liquibase update (${step}) завершился кодом ${code} — миграция не рабочая`);
      }
    };

    await update('первый накат');

    // Откат всех changeset: созданного нет, повторный накат проходит.
    const rollback = await runLiquibase(
      ['rollback-count', `--count=${changesetCount}`, `--changelog-file=${changelogFile}`],
      config,
      options.databaseName,
    );
    if (rollback !== 0) {
      fail(`liquibase rollback-count завершился кодом ${rollback} — откат не рабочий`);
    }
    await expectDatabaseEmpty(options.databaseName, config);
    await update('накат после отката');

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

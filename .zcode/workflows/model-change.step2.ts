// Шаг 2 Рабочего процесса изменения модели для ZCode-сценария model-change:
// подготовка Проверочной базы данных, Сверка 2, Накат и очистка — над службами
// окружения (ENV-002). Не Инструмент forge: функции шага 2 закреплены решением
// о Рабочем процессе с исполнителем «Инструмент», их Инструмент — отдельная
// задача; этот сценарий — механизм носителя в ZCode и уходит вместе с ним.
//
// node .zcode/workflows/model-change.step2.ts <ping|prepare|check|apply|clean>
//   [--project <каталог>] [--database <имя>] [--index-prefix <префикс>] [--insecure-tls]
// Каталог моделируемого проекта — относительно корня forge, по умолчанию корень.
// Имя базы и префикс индексов обязаны начинаться с forge_verification: сценарий
// удаляет базу и индексы, и тронуть чужие он не может.
// Коды возврата: 0 — выполнено; 1 — отрицательный результат Сверки 2, ошибка
// применения у цели либо очистка не достигла пустоты; 2 — не смог начать или
// продолжить: аргументы, секреты, недоступная служба, нет данных наката,
// неудаляемые при подготовке индексы, среда Liquibase у цели, авария команды.
//
// Пароль PostgreSQL уходит процессу liquibase только переменной окружения
// LIQUIBASE_COMMAND_PASSWORD — в аргументах и файлах секретов нет (ENV-005).

import { spawn } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import pg from 'pg';

const forgeRoot = resolve(import.meta.dirname, '../..');

type Command = 'ping' | 'prepare' | 'check' | 'apply' | 'clean';

const COMMANDS = new Set<string>(['ping', 'prepare', 'check', 'apply', 'clean']);

const USAGE =
  'использование: node .zcode/workflows/model-change.step2.ts <ping|prepare|check|apply|clean> ' +
  '[--project <каталог>] [--database <имя>] [--index-prefix <префикс>] [--insecure-tls]';

// Имена попадают в SQL и в адреса, а сценарий удаляет базу и индексы: только
// Проверочная база данных forge — имя с обязательным началом, без прочих символов.
const DATABASE_NAME = /^forge_verification(_[a-z0-9_]+)?$/;
const INDEX_PREFIX = /^forge_verification(_[a-z0-9_-]+)?_$/;

// Коды причины ошибки TLS, означающие недоверенный сертификат службы.
const CERTIFICATE_CODES = new Set([
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'CERT_HAS_EXPIRED',
  'ERR_TLS_CERT_ALTNAME_INVALID',
]);

function fail(message: string, code: number): never {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

function failUsage(message: string): never {
  fail(message, 2);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function tail(text: string, limit: number): string {
  const trimmed = text.trim();
  return trimmed.length <= limit ? trimmed : `…${trimmed.slice(trimmed.length - limit)}`;
}

const argv = process.argv.slice(2);

// Секрет в аргументе отвергается до разбора остальных (ENV-005).
if (argv.some((arg) => arg === '--password' || arg.startsWith('--password='))) {
  failUsage(
    'пароль передаётся только переменной окружения (POSTGRES_PASSWORD для postgresql, OPENSEARCH_ADMIN_PASSWORD для opensearch), аргументом он не принимается',
  );
}

let parsed: ReturnType<typeof parseArgs>;
try {
  parsed = parseArgs({
    args: argv,
    options: {
      project: { type: 'string' },
      database: { type: 'string' },
      'index-prefix': { type: 'string' },
      'insecure-tls': { type: 'boolean' },
    },
    allowPositionals: true,
    strict: true,
  });
} catch (error) {
  failUsage(`аргументы команды не разобраны: ${errorMessage(error)}`);
}

const command = parsed.positionals[0];
if (command === undefined || !COMMANDS.has(command)) {
  failUsage(`команда не задана или неизвестна: ${command ?? '<нет>'} (допустимы: ${[...COMMANDS].join(', ')})`);
}
if (parsed.positionals.length > 1) {
  failUsage(`лишние позиционные аргументы: ${parsed.positionals.slice(1).join(' ')}`);
}

function option(name: string): string | undefined {
  const value = parsed.values[name];
  return typeof value === 'string' ? value : undefined;
}

const projectDir = resolve(forgeRoot, option('project') ?? '.');
const databaseName = option('database') ?? 'forge_verification';
const indexPrefix = option('index-prefix') ?? 'forge_verification_';
const insecureTls = parsed.values['insecure-tls'] === true;

if (databaseName.length > 63 || !DATABASE_NAME.test(databaseName)) {
  failUsage(
    `имя базы данных — forge_verification или forge_verification_<суффикс> из строчных латинских букв, цифр и подчёркивания: ${databaseName}`,
  );
}
if (!INDEX_PREFIX.test(indexPrefix)) {
  failUsage(
    `префикс индексов — forge_verification_ или forge_verification_<суффикс>_ из строчных латинских букв, цифр, подчёркиваний и дефисов: ${indexPrefix}`,
  );
}

// Служба OpenSearch окружения отвечает по HTTPS с самоподписанным сертификатом.
// Проверка сертификата отключается только явным флагом вызвавшего — без него
// сертификат должен быть доверен окружением (NODE_EXTRA_CA_CERTS). У Инструмента
// сверки флага нет — решение 15 ADR о Сверке Модели из базы данных; флаг здесь —
// согласие вызвавшего на исключение для служб окружения, а не свойство Инструмента.
if (insecureTls) {
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
}

function pgPort(): number {
  return Number(process.env.PG_PORT ?? 5432);
}

function osPort(): number {
  return Number(process.env.OPENSEARCH_PORT ?? 9200);
}

function requireSecret(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    fail(`Секретная переменная ${name} не задана: подключите .env workspace (ENV-005)`, 2);
  }
  return value;
}

interface PgConfig {
  host: string;
  port: number;
  user: string;
  password: string;
}

function pgConfig(): PgConfig {
  return {
    host: '127.0.0.1',
    port: pgPort(),
    user: 'postgres',
    password: requireSecret('POSTGRES_PASSWORD'),
  };
}

/** Подключение к служебной базе PostgreSQL; недоступная служба — код 2. */
async function connectMaintenance(config: PgConfig): Promise<pg.Client> {
  const client = new pg.Client({ ...config, database: 'postgres' });
  try {
    await client.connect();
  } catch (error) {
    fail(
      `Служба PostgreSQL (порт ${config.port}) недоступна: поднимите окружение задачей mise run env-up. Причина: ${errorMessage(error)}`,
      2,
    );
  }
  return client;
}

/** Целевая база отвечает на подключение — иначе liquibase останется без адреса. */
async function requireTargetDatabase(config: PgConfig): Promise<void> {
  const client = new pg.Client({ ...config, database: databaseName });
  try {
    await client.connect();
    await client.query('SELECT 1');
  } catch (error) {
    fail(
      `База ${databaseName} недоступна: выполните подготовку Проверочной базы данных (prepare). Причина: ${errorMessage(error)}`,
      2,
    );
  } finally {
    await client.end().catch(() => undefined);
  }
}

function osPassword(): string {
  return requireSecret('OPENSEARCH_ADMIN_PASSWORD');
}

function osHeaders(password: string): Record<string, string> {
  return {
    authorization: 'Basic ' + Buffer.from(`admin:${password}`).toString('base64'),
    'content-type': 'application/json',
  };
}

/** Строка причины ошибки TLS — чтобы вызвавший видел, дело в сертификате. */
function tlsCause(error: unknown): string {
  const cause = (error as { cause?: { code?: unknown } } | null)?.cause;
  const code = typeof cause?.code === 'string' ? cause.code : '';
  if (!CERTIFICATE_CODES.has(code)) {
    return '';
  }
  return ` Сертификат OpenSearch не доверен (${code}): доверьте его окружению (NODE_EXTRA_CA_CERTS) или передайте --insecure-tls — отключение проверки сертификата.`;
}

async function osRequest(
  path: string,
  init: { method?: string; body?: string },
  password: string,
): Promise<Response> {
  try {
    return await fetch(`https://127.0.0.1:${osPort()}${path}`, {
      method: init.method ?? 'GET',
      headers: osHeaders(password),
      body: init.body,
    });
  } catch (error) {
    fail(
      `Служба OpenSearch (порт ${osPort()}) недоступна: поднимите окружение задачей mise run env-up. Причина: ${errorMessage(error)}.${tlsCause(error)}`,
      2,
    );
  }
}

/** Несистемные индексы с префиксом Проверочной базы данных. */
async function osIndices(password: string): Promise<string[]> {
  const response = await osRequest('/_cat/indices?h=index&format=json', {}, password);
  if (!response.ok) {
    fail(`OpenSearch не отдал перечень индексов: HTTP ${response.status} ${await response.text()}`, 2);
  }
  const body = (await response.json()) as { index?: unknown }[];
  return body
    .map((row) => row.index)
    .filter((name): name is string => typeof name === 'string')
    .filter((name) => name.startsWith(indexPrefix) && !name.startsWith('.'));
}

async function dropDatabase(config: PgConfig): Promise<void> {
  const client = await connectMaintenance(config);
  try {
    await client.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
  } finally {
    await client.end();
  }
}

/** Обе службы на связи и секреты заданы — прежде чем что-либо менять. */
async function checkServices(): Promise<void> {
  const config = pgConfig();
  const password = osPassword();
  const client = await connectMaintenance(config);
  try {
    await client.query('SELECT 1');
  } finally {
    await client.end();
  }
  await osIndices(password);
}

interface IndexFile {
  /** Имя индекса без префикса — из имени файла. */
  readonly name: string;
  readonly body: string;
}

function changelogPath(): string {
  return join(projectDir, 'apply-data', 'changelogs', 'root-changelog.xml');
}

/** Данные наката на месте: корневой changelog читается; возвращает Index JSON. */
async function requireApplyData(): Promise<IndexFile[]> {
  try {
    await readFile(changelogPath(), 'utf8');
  } catch {
    fail(
      `Нет данных наката — сначала выведите их задачей model-apply-data: ${relative(forgeRoot, changelogPath())} не читается`,
      2,
    );
  }
  const dir = join(projectDir, 'apply-data', 'opensearch');
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    fail(`Нет Index JSON — сначала выведите данные наката задачей model-apply-data: ${relative(forgeRoot, dir)} не читается`, 2);
  }
  const files: IndexFile[] = [];
  for (const entry of entries.sort()) {
    if (!entry.endsWith('.json')) continue;
    files.push({ name: entry.replace(/\.json$/, ''), body: await readFile(join(dir, entry), 'utf8') });
  }
  return files;
}

interface LiquibaseRun {
  readonly code: number;
  /** Всё, что Liquibase написал в поток ошибок и в вывод, — для классификации отказа. */
  readonly output: string;
}

/**
 * Запускает Liquibase с changelogом из каталога результата. Пароль — переменной
 * окружения дочернего процесса; секреты PostgreSQL и OpenSearch окружения
 * дочернему процессу не передаются.
 */
function runLiquibase(liquibaseCommand: 'update-sql' | 'update', config: PgConfig): Promise<LiquibaseRun> {
  // Liquibase 5 разрешает changelog-file относительно каталога запуска; пакеты
  // PostgreSQL лежат в liquibase_libs корня forge — запуск из него.
  const changelogFile = relative(forgeRoot, changelogPath());
  const childEnv: NodeJS.ProcessEnv = { ...process.env, LIQUIBASE_COMMAND_PASSWORD: config.password };
  delete childEnv.POSTGRES_PASSWORD;
  delete childEnv.OPENSEARCH_ADMIN_PASSWORD;
  return new Promise<LiquibaseRun>((resolveRun) => {
    let output = '';
    const collect = (chunk: Buffer) => {
      output += chunk.toString();
    };
    const child = spawn(
      'liquibase',
      [
        liquibaseCommand,
        `--changelog-file=${changelogFile}`,
        `--url=jdbc:postgresql://${config.host}:${config.port}/${databaseName}`,
        `--username=${config.user}`,
      ],
      { cwd: forgeRoot, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    child.stdout.on('data', (chunk: Buffer) => {
      process.stdout.write(chunk);
      collect(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      process.stderr.write(chunk);
      collect(chunk);
    });
    child.on('error', (error) => fail(`Не удалось запустить liquibase: ${error.message}`, 2));
    child.on('close', (code) => resolveRun({ code: code ?? -1, output }));
  });
}

/**
 * Отказ Liquibase делится по его собственным маркерам. Неприменимость данных наката
 * (1) — ошибки проверки changeset и его применения: их видно на стоп-знаке 2, и
 * доработка черновика их лечит. Всё остальное (2) — среда: связь с базой, драйвер,
 * запуск самого Liquibase; доработкой черновика это не лечится.
 */
function classifyLiquibaseFailure(run: LiquibaseRun): 1 | 2 {
  const notApplicable =
    run.code > 0 &&
    (run.output.includes('Validation Failed') || run.output.includes('Migration failed for change set'));
  return notApplicable ? 1 : 2;
}

async function ping(): Promise<void> {
  await checkServices();
  console.log(`Службы доступны: PostgreSQL (порт ${pgPort()}) и OpenSearch (порт ${osPort()}) отвечают, секреты заданы.`);
}

/** Новый черновик — пустая база; изменённый (приведение к main) ждёт разницы с базовой версией. */
async function prepare(): Promise<void> {
  const config = pgConfig();
  const password = osPassword();

  // Сначала обе службы на связи — иначе базу не трогаем.
  await checkServices();
  await dropDatabase(config);
  const client = await connectMaintenance(config);
  try {
    await client.query(`CREATE DATABASE ${databaseName}`);
  } finally {
    await client.end();
  }

  for (const indexName of await osIndices(password)) {
    const response = await osRequest(`/${encodeURIComponent(indexName)}`, { method: 'DELETE' }, password);
    if (!response.ok) {
      fail(`Индекс ${indexName} не удалён при подготовке: HTTP ${response.status} ${await response.text()}`, 2);
    }
  }
  const left = await osIndices(password);
  if (left.length > 0) {
    fail(`После подготовки остались индексы: ${left.join(', ')}`, 2);
  }
  console.log(
    `Проверочная база данных пустая: PostgreSQL — база ${databaseName} создана заново; ` +
      `OpenSearch — индексов с префиксом ${indexPrefix} нет.`,
  );
}

/**
 * Сверка 2 для OpenSearch — статическая: штатного dry-run у цели нет (открытый
 * вопрос реализации в решении о Рабочем процессе). Index JSON разбирается и
 * описывает mapping, цель пуста. Возвращает false, когда данные не применимы.
 */
async function checkOpensearch(files: readonly IndexFile[], password: string): Promise<boolean> {
  const problems: string[] = [];
  for (const file of files) {
    const label = `${indexPrefix}${file.name}`;
    let body: unknown;
    try {
      body = JSON.parse(file.body);
    } catch (error) {
      problems.push(`${label}: Index JSON не разбирается — ${errorMessage(error)}`);
      continue;
    }
    const properties = (body as { mappings?: { properties?: unknown } } | null)?.mappings?.properties;
    if (typeof properties !== 'object' || properties === null) {
      problems.push(`${label}: в Index JSON нет mappings.properties`);
      continue;
    }
    const fields = Object.entries(properties as Record<string, { type?: unknown }>).map(
      ([name, definition]) => `${name}:${typeof definition.type === 'string' ? definition.type : '?'}`,
    );
    console.log(`Будет создан индекс ${label}: ${fields.join(', ')}`);
  }
  for (const indexName of await osIndices(password)) {
    problems.push(`${indexName}: индекс уже есть в Проверочной базе данных`);
  }
  if (problems.length > 0) {
    for (const problem of problems) {
      process.stderr.write(`${problem}\n`);
    }
    console.log('Цель opensearch: данные наката не применимы.');
    return false;
  }
  console.log(
    'Цель opensearch: Index JSON разбирается и описывает mapping, цель пуста — данные наката применимы; ' +
      'проверка статическая: штатного dry-run у цели нет.',
  );
  return true;
}

/** Сверка 2: применимость данных наката — без применения; что будет применено. */
async function check(): Promise<void> {
  const files = await requireApplyData();
  const config = pgConfig();
  const password = osPassword();

  await requireTargetDatabase(config);
  const sql = await runLiquibase('update-sql', config);
  let postgresqlApplicable = true;
  if (sql.code !== 0) {
    const kind = classifyLiquibaseFailure(sql);
    if (kind === 2) {
      fail(`Сверка 2 не смогла выполниться: liquibase update-sql дал код ${sql.code}.\n${tail(sql.output, 2000)}`, 2);
    }
    postgresqlApplicable = false;
    // Причина — в поток ошибок: оттуда её читает стоп-знак 2 Рабочего процесса.
    process.stderr.write(`Цель postgresql: данные наката не применимы — liquibase update-sql дал код ${sql.code}.\n${tail(sql.output, 1500)}\n`);
  } else {
    console.log('Цель postgresql: применимы — SQL выше будет применён.');
  }

  const opensearchApplicable = await checkOpensearch(files, password);
  if (!postgresqlApplicable || !opensearchApplicable) {
    fail('Сверка 2: данные наката не применимы к целям.', 1);
  }
  console.log('Сверка 2: данные наката применимы к обеим целям.');
}

/** Накат: данные наката применяются ко всем целям — сначала PostgreSQL. */
async function apply(): Promise<void> {
  const files = await requireApplyData();
  const config = pgConfig();
  const password = osPassword();

  await requireTargetDatabase(config);
  const update = await runLiquibase('update', config);
  if (update.code !== 0) {
    const kind = classifyLiquibaseFailure(update);
    fail(`Цель postgresql: liquibase update дал код ${update.code}.\n${tail(update.output, 2000)}`, kind);
  }
  console.log(`Цель postgresql: данные наката применены в базу ${databaseName}.`);

  for (const file of files) {
    const indexName = `${indexPrefix}${file.name}`;
    const response = await osRequest(`/${encodeURIComponent(indexName)}`, { method: 'PUT', body: file.body }, password);
    if (!response.ok) {
      fail(
        `Цель postgresql применена; цель opensearch: схема индекса ${indexName} не применилась — HTTP ${response.status} ${await response.text()}`,
        1,
      );
    }
  }
  console.log(`Данные наката применены ко всем целям: PostgreSQL — база ${databaseName}; OpenSearch — индексов создано: ${files.length}.`);
}

/** Очистка: пустая Проверочная база данных; проверяет, что созданного не осталось. */
async function clean(): Promise<void> {
  const config = pgConfig();
  const password = osPassword();

  await dropDatabase(config);
  for (const indexName of await osIndices(password)) {
    const response = await osRequest(`/${encodeURIComponent(indexName)}`, { method: 'DELETE' }, password);
    if (!response.ok) {
      fail(`Индекс ${indexName} не удалён: HTTP ${response.status} ${await response.text()}`, 1);
    }
  }

  const client = await connectMaintenance(config);
  try {
    const result = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [databaseName]);
    if (result.rowCount !== 0) {
      fail(`База ${databaseName} не удалена`, 1);
    }
  } finally {
    await client.end();
  }
  const left = await osIndices(password);
  if (left.length > 0) {
    fail(`Индексы не удалены: ${left.join(', ')}`, 1);
  }
  console.log(`Проверочная база данных пустая: база ${databaseName} удалена; индексов с префиксом ${indexPrefix} нет.`);
}

const RUN: Record<Command, () => Promise<void>> = { ping, prepare, check, apply, clean };

// Авария внутри команды — ошибка исполнения, а не трассировка: код 2 и одна строка.
await RUN[command as Command]().catch((error: unknown) => {
  fail(`Сценарий шага 2 аварийно завершился: ${errorMessage(error)}`, 2);
});
process.exit(0);

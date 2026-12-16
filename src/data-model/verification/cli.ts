// Команда «Сверка Модели из базы данных с черновиком» (Сверка 3) и «Сверка 2 —
// применимость данных наката» (D5, D6): разбор аргументов встроенным
// util.parseArgs, значения по умолчанию из переменных окружения, секреты —
// только переменные окружения. Каталог моделируемого проекта — первый
// позиционный аргумент вне перечня подкоманд, по умолчанию текущий; вызов
// с --target — Сверка 3, с подкомандой check-apply-data — Сверка 2.
// Коды возврата: 0 — сходится и применимо, 1 — расхождения и неприменимо,
// 2 — ошибка исполнения.

import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import pg from 'pg';
import { VerifyModelUseCase } from './application/verify-model-use-case.ts';
import { CheckApplyDataUseCase } from './application/check-apply-data.ts';
import { EnvironmentError } from '../shared/index.ts';
import { createModelReader } from '../index.ts';
import { createConfigReader } from '../index.ts';
import { VerificationDatabaseName, VerificationIndexPrefix } from '../apply/index.ts';
import { ModelDraftImageBuilder } from './infrastructure/draft-image-builder.ts';
import { readBaseKitIndices } from '../apply/index.ts';
import { PostgresqlSchemaReader } from './infrastructure/postgresql/schema-reader.ts';
import { OpensearchSchemaReader } from './infrastructure/opensearch/schema-reader.ts';
import { StdoutReportWriter } from './infrastructure/stdout-report-writer.ts';
import { ApplyDataProbeAdapter, ProcessCheckApplyDataReporter } from './infrastructure/apply-data-probe.ts';
import type { VerificationInput } from './application/contracts.ts';

const forgeRoot = resolve(import.meta.dirname, '../../..');
const SUBCOMMANDS = new Set(['check-apply-data']);

function failUsage(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

const argv = process.argv.slice(2);

// Секрет в аргументе отвергается до разбора остальных (ENV-005).
if (argv.some((arg) => arg === '--password' || arg.startsWith('--password='))) {
  failUsage(
    'пароль передаётся только переменной окружения (POSTGRES_PASSWORD для postgresql, OPENSEARCH_ADMIN_PASSWORD для opensearch), аргументом он не принимается',
  );
}

let args: ReturnType<typeof parseArgs>;
try {
  args = parseArgs({
    args: argv,
    options: {
      target: { type: 'string' },
      database: { type: 'string' },
      host: { type: 'string' },
      port: { type: 'string' },
      user: { type: 'string' },
      'index-prefix': { type: 'string' },
      'base-kit': { type: 'string' },
    },
    allowPositionals: true,
    strict: true,
  });
} catch (error) {
  failUsage(
    `аргументы команды не разобраны: ${error instanceof Error ? error.message : String(error)}`,
  );
}

// Каталог проекта — первый позиционный аргумент вне перечня подкоманд.
const positionals = args.positionals;
let projectArg: string | undefined;
let subcommand: string | undefined;
let extra: string[];
if (positionals[0] !== undefined && !SUBCOMMANDS.has(positionals[0])) {
  projectArg = positionals[0];
  subcommand = positionals[1];
  extra = positionals.slice(2);
} else {
  subcommand = positionals[0];
  extra = positionals.slice(1);
}
if (extra.length > 0) {
  failUsage(`лишние позиционные аргументы: ${extra.join(' ')}`);
}
if (subcommand !== undefined && !SUBCOMMANDS.has(subcommand)) {
  failUsage(`подкоманда не задана или неизвестна: ${subcommand} (допустимы: check-apply-data)`);
}

function option(name: string): string | undefined {
  const value = args.values[name];
  return typeof value === 'string' ? value : undefined;
}

// --- Сверка 2 — применимость данных наката --------------------------------

if (subcommand === 'check-apply-data') {
  let database: VerificationDatabaseName;
  let indexPrefix: VerificationIndexPrefix;
  try {
    database = VerificationDatabaseName.from(option('database') ?? 'forge_verification');
    indexPrefix = VerificationIndexPrefix.from(option('index-prefix') ?? 'forge_verification_');
  } catch (error) {
    failUsage(error instanceof Error ? error.message : String(error));
  }

  try {
    const reporter = new ProcessCheckApplyDataReporter();
    const probe = new ApplyDataProbeAdapter({
      projectDir: resolve(forgeRoot, projectArg ?? '.'),
      database: database.value,
      indexPrefix: indexPrefix.value,
      env: process.env,
      reporter,
    });
    // Базовый комплект: имена его индексов — какие индексы на цели ожидаемы.
    const baseKitDir = option('base-kit');
    const baseKitIndices = baseKitDir === undefined ? undefined : await readBaseKitIndices(resolve(forgeRoot, baseKitDir));
    const output = await new CheckApplyDataUseCase({ probe, reporter }).execute({
      indexPrefix: indexPrefix.value,
      ...(baseKitIndices === undefined ? {} : { baseKitIndices }),
    });
    process.exit(output.status === 'applicable' ? 0 : 1);
  } catch (error) {
    if (error instanceof EnvironmentError) {
      process.stderr.write(`${error.message}\n`);
      process.exit(2);
    }
    // Авария — ошибка исполнения, а не трассировка: одна строка и код 2.
    process.stderr.write(`Команда аварийно завершилась: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(2);
  }
}

// Флаг --base-kit принимает только Сверка 2.
if (option('base-kit') !== undefined && subcommand !== 'check-apply-data') {
  failUsage('флаг --base-kit принимает только подкоманда check-apply-data');
}
if (argv.filter((arg) => arg === '--base-kit' || arg.startsWith('--base-kit=')).length > 1) {
  failUsage('флаг --base-kit задаётся один раз');
}

// --- Сверка 3 — сверка Модели из базы данных с черновиком -----------------

const projectDir = resolve(projectArg ?? '.');

const target = option('target');
if (target !== 'postgresql' && target !== 'opensearch') {
  failUsage(
    `цель не задана или неизвестна: ${target ?? '<нет>'} (допустимы postgresql и opensearch)`,
  );
}

const defaultPort = target === 'postgresql'
  ? (process.env.PG_PORT ?? 5432)
  : (process.env.OPENSEARCH_PORT ?? 9200);
const port = Number(option('port') ?? defaultPort);
if (!Number.isInteger(port) || port <= 0) {
  failUsage(`порт должен быть целым положительным числом, получено: ${option('port') ?? defaultPort}`);
}

const secretName = target === 'postgresql' ? 'POSTGRES_PASSWORD' : 'OPENSEARCH_ADMIN_PASSWORD';
const password = process.env[secretName];
if (password === undefined || password === '') {
  failUsage(`секретная переменная ${secretName} не задана: подключите .env workspace (ENV-005)`);
}

if (target === 'postgresql' && !option('database')) {
  failUsage('для цели postgresql обязателен аргумент --database');
}

const input: VerificationInput = {
  target,
  host: option('host') ?? '127.0.0.1',
  port,
  user: option('user') ?? (target === 'postgresql' ? 'postgres' : 'admin'),
  password,
  database: option('database'),
  indexPrefix: option('index-prefix'),
};

const useCase = new VerifyModelUseCase({
  modelReader: createModelReader(projectDir),
  configReader: createConfigReader(projectDir),
  draftImageBuilder: new ModelDraftImageBuilder(),
  targetSchemaReader:
    target === 'postgresql'
      ? new PostgresqlSchemaReader((config) => {
          const client = new pg.Client(config);
          return {
            query: (sql: string, params?: readonly unknown[]) =>
              client.query(sql, params as unknown[] | undefined),
            connect: async () => {
              await client.connect();
            },
            end: () => client.end(),
          };
        })
      : new OpensearchSchemaReader(),
  reportWriter: new StdoutReportWriter(),
});

try {
  const output = await useCase.execute(input);

  if (output.status === 'violations') {
    for (const violation of output.violations) {
      process.stderr.write(`${violation.file}:${violation.line}: ${violation.message}\n`);
    }
    process.exit(2);
  }

  process.exit(output.status === 'matches' ? 0 : 1);
} catch (error) {
  if (error instanceof EnvironmentError) {
    process.stderr.write(`${error.message}\n`);
    process.exit(2);
  }
  throw error;
}

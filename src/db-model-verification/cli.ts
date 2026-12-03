// Команда «Сверка Модели из базы данных с черновиком» (D5): разбор аргументов
// встроенным util.parseArgs, значения по умолчанию из переменных окружения,
// секреты — только переменные окружения. Коды возврата: 0 — сходится,
// 1 — расхождения, 2 — ошибка исполнения.

import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import pg from 'pg';
import { VerifyModelUseCase } from './application/verify-model-use-case.ts';
import { EnvironmentError } from '../data-model/application/errors.ts';
import { BufModelReader } from '../data-model/infrastructure/buf-model-reader.ts';
import { ForgeConfigReader } from '../data-model/infrastructure/forge-config-reader.ts';
import { ModelDraftImageBuilder } from './infrastructure/draft-image-builder.ts';
import { PostgresqlSchemaReader } from './infrastructure/postgresql/schema-reader.ts';
import { OpensearchSchemaReader } from './infrastructure/opensearch/schema-reader.ts';
import { StdoutReportWriter } from './infrastructure/stdout-report-writer.ts';
import type { VerificationInput } from './application/contracts.ts';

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
    },
    allowPositionals: true,
    strict: true,
  });
} catch (error) {
  failUsage(
    `аргументы команды не разобраны: ${error instanceof Error ? error.message : String(error)}`,
  );
}

function option(name: string): string | undefined {
  const value = args.values[name];
  return typeof value === 'string' ? value : undefined;
}

const projectDir = resolve(args.positionals[0] ?? '.');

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
  modelReader: new BufModelReader(projectDir),
  configReader: new ForgeConfigReader(projectDir),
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

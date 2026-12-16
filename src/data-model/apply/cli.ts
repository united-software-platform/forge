// Команда «Вывод данных наката», экспорт комплекта и Накат в Проверочную
// базу данных: node src/data-model/apply/cli.ts [<каталог>] <подкоманда> [флаги].
// Каталог моделируемого проекта — первый позиционный аргумент вне перечня
// подкоманд, по умолчанию текущий. Вызов без подкоманды — вывод данных
// наката; export — комплект Данных наката для проекта-потребителя: в каталог
// (--dest) или документом в стандартный вывод (--stdout); ping, prepare,
// apply, clean — Накат в Проверочную базу данных, её проверка, подготовка
// и очистка. Коды возврата: 0 — выполнено и пустой модуль, 1 — нарушения,
// неполные Данные наката и отрицательный результат Наката, 2 — ошибка
// окружения и неверный вызов.

import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { ApplyDataOutputUseCase } from './application/apply-data-output-use-case.ts';
import { ExportApplyDataKitUseCase } from './application/export-apply-data-kit-use-case.ts';
import { ApplyToVerificationDatabaseUseCase } from './application/apply-to-verification-database.ts';
import { CleanVerificationDatabaseUseCase } from './application/clean-verification-database.ts';
import { PingVerificationDatabaseUseCase } from './application/ping-verification-database.ts';
import { PrepareVerificationDatabaseUseCase } from './application/prepare-verification-database.ts';
import { EnvironmentError } from '../shared/index.ts';
import { createModelReader } from '../index.ts';
import { createConfigReader } from '../index.ts';
import { VerificationDatabaseName, VerificationIndexPrefix } from './index.ts';
import type { VerificationRunOutput } from './index.ts';
import { readServiceEnvironment } from './infrastructure/verification-database/environment.ts';
import { PostgresqlAdminVerificationDatabase } from './infrastructure/verification-database/postgresql-admin.ts';
import { OpensearchVerificationIndices } from './infrastructure/verification-database/opensearch-indices.ts';
import { LiquibaseMigrations } from './infrastructure/verification-database/liquibase-migrations.ts';
import { DirectoryApplyDataSource } from './infrastructure/verification-database/apply-data-source.ts';
import { ProcessRunOutput } from './infrastructure/run-output.ts';
import { DirectoryResultWriter } from './infrastructure/result-writer.ts';
import { DirectoryLayoutSource } from './infrastructure/kit/source.ts';
import { DirectoryBaseKitMaterial, DirectoryBaseKitSource } from './infrastructure/base-kit-source.ts';
import { DirectoryKitWriter } from './infrastructure/kit/writer.ts';
import { MemoryKitWriter } from './infrastructure/kit/memory-writer.ts';
import { kitDocument } from './infrastructure/kit/document.ts';
import { LiquibaseChangelogAdapter } from './infrastructure/liquibase/adapter.ts';
import { OpensearchIndexAdapter } from './infrastructure/opensearch/adapter.ts';
import { SystemClock } from './infrastructure/system-clock.ts';

const forgeRoot = resolve(import.meta.dirname, '../../..');

const SUBCOMMANDS = new Set(['export', 'ping', 'prepare', 'apply', 'clean']);
const RUN_SUBCOMMANDS = new Set(['ping', 'prepare', 'apply', 'clean']);
const RUN_USAGE = 'допустимы: ping, prepare, apply, clean, export';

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
      database: { type: 'string' },
      'index-prefix': { type: 'string' },
      dest: { type: 'string' },
      stdout: { type: 'boolean' },
      'base-kit': { type: 'string' },
    },
    allowPositionals: true,
    strict: true,
  });
} catch (error) {
  failUsage(`аргументы команды не разобраны: ${error instanceof Error ? error.message : String(error)}`);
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
  failUsage(`подкоманда не задана или неизвестна: ${subcommand} (${RUN_USAGE})`);
}

function option(name: string): string | undefined {
  const value = args.values[name];
  return typeof value === 'string' ? value : undefined;
}

function flag(name: string): boolean {
  return args.values[name] === true;
}

// Флаги подкоманды: --database и --index-prefix — флаги Наката, --dest
// и --stdout — флаги export, --base-kit — флаги вывода, export и prepare;
// флаг без своей подкоманды — ошибка вызова.
if (subcommand === undefined && (option('database') !== undefined || option('index-prefix') !== undefined)) {
  failUsage(`подкоманда не задана (${RUN_USAGE})`);
}
if (subcommand !== 'export' && (option('dest') !== undefined || flag('stdout'))) {
  failUsage(`флаги --dest и --stdout принимает только подкоманда export (${RUN_USAGE})`);
}
if (
  subcommand !== undefined &&
  subcommand !== 'export' &&
  subcommand !== 'prepare' &&
  option('base-kit') !== undefined
) {
  failUsage('флаг --base-kit принимают вывод данных наката, export и prepare');
}
if (argv.filter((arg) => arg === '--base-kit' || arg.startsWith('--base-kit=')).length > 1) {
  failUsage('флаг --base-kit задаётся один раз');
}

// --- Накат в Проверочную базу данных --------------------------------------

if (subcommand !== undefined && RUN_SUBCOMMANDS.has(subcommand)) {
  const projectDir = resolve(forgeRoot, projectArg ?? '.');
  let database: VerificationDatabaseName;
  let indexPrefix: VerificationIndexPrefix;
  try {
    database = VerificationDatabaseName.from(option('database') ?? 'forge_verification');
    indexPrefix = VerificationIndexPrefix.from(option('index-prefix') ?? 'forge_verification_');
  } catch (error) {
    failUsage(error instanceof Error ? error.message : String(error));
  }

  try {
    const serviceEnv = readServiceEnvironment(process.env);
    const output = new ProcessRunOutput();
    const runInput = {
      database,
      indexPrefix,
      postgresqlPort: serviceEnv.pgPort,
      opensearchPort: serviceEnv.osPort,
    };
    const verificationDatabase = new PostgresqlAdminVerificationDatabase({
      host: '127.0.0.1',
      port: serviceEnv.pgPort,
      user: 'postgres',
      password: serviceEnv.postgresPassword,
      database: database.value,
    });
    const indices = new OpensearchVerificationIndices({
      host: '127.0.0.1',
      port: serviceEnv.osPort,
      adminPassword: serviceEnv.opensearchAdminPassword,
      indexPrefix: indexPrefix.value,
    });
    const migrations = new LiquibaseMigrations({
      forgeRoot,
      projectDir,
      host: '127.0.0.1',
      port: serviceEnv.pgPort,
      user: 'postgres',
      password: serviceEnv.postgresPassword,
      database: database.value,
      output,
    });
    const dataSource = new DirectoryApplyDataSource({ forgeRoot, projectDir });

    // Материал базового комплекта: читается до обращения к службам —
    // неполный комплект отказывает кодом 2 раньше всякой подготовки.
    const baseKitDir = subcommand === 'prepare' ? option('base-kit') : undefined;
    const baseKitMaterial = baseKitDir === undefined
      ? undefined
      : await new DirectoryBaseKitMaterial(resolve(forgeRoot, baseKitDir)).read();
    const baseKitMigrations = baseKitDir === undefined
      ? undefined
      : new LiquibaseMigrations({
          forgeRoot,
          projectDir,
          ...(baseKitMaterial === undefined ? {} : { baseKitChangelogPath: baseKitMaterial.changelogFile }),
          host: '127.0.0.1',
          port: serviceEnv.pgPort,
          user: 'postgres',
          password: serviceEnv.postgresPassword,
          database: database.value,
          output,
        });

    let run: VerificationRunOutput;
    switch (subcommand) {
      case 'ping':
        run = await new PingVerificationDatabaseUseCase({ database: verificationDatabase, indices, output }).execute(runInput);
        break;
      case 'prepare':
        run = await new PrepareVerificationDatabaseUseCase({
          database: verificationDatabase,
          indices,
          output,
          ...(baseKitMigrations === undefined ? {} : { baseKitMigrations }),
        }).execute({
          ...runInput,
          ...(baseKitMaterial === undefined ? {} : { baseKit: baseKitMaterial }),
        });
        break;
      case 'apply':
        run = await new ApplyToVerificationDatabaseUseCase({
          database: verificationDatabase,
          indices,
          migrations,
          dataSource,
          output,
        }).execute(runInput);
        break;
      default:
        run = await new CleanVerificationDatabaseUseCase({ database: verificationDatabase, indices, output }).execute(runInput);
        break;
    }
    process.exit(run.status === 'done' ? 0 : 1);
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

// --- Вывод данных наката и экспорт комплекта — прежние вызовы -------------

const resultDir = resolve(projectArg ?? '.');

/** Опции источника раскладки экспорта: каталог результата, пакеты драйвера
 *  и — с флагом — каталог базового комплекта относительно корня forge. */
function exportLayoutOptions(): { readonly resultDir: string; readonly liquibaseLibsDir: string; readonly baseKitDir?: string } {
  const baseKitDir = option('base-kit');
  return {
    resultDir,
    liquibaseLibsDir: resolve('liquibase_libs'),
    ...(baseKitDir === undefined ? {} : { baseKitDir: resolve(forgeRoot, baseKitDir) }),
  };
}
// Форма комплекта: каталог (--dest) или документ в стандартный вывод (--stdout).
const documentForm = subcommand === 'export' && flag('stdout');

if (subcommand === 'export' && option('dest') === undefined && !documentForm) {
  failUsage(
    'экспорту нужна форма комплекта: cli.ts <каталог результата> export --dest <каталог комплекта> | --stdout',
  );
}
if (subcommand === 'export' && option('dest') !== undefined && documentForm) {
  failUsage('флаги --dest и --stdout исключают друг друга: комплект записывается в каталог или печатается документом');
}

try {
  if (subcommand !== 'export') {
    const baseKitDir = option('base-kit');
    const useCase = new ApplyDataOutputUseCase({
      modelReader: createModelReader(resultDir),
      configReader: createConfigReader(resultDir),
      resultWriter: new DirectoryResultWriter(resultDir),
      clock: new SystemClock(),
      ...(baseKitDir === undefined ? {} : { baseKitSource: new DirectoryBaseKitSource(resolve(forgeRoot, baseKitDir)) }),
      postgresqlAdapter: new LiquibaseChangelogAdapter(),
      opensearchAdapter: new OpensearchIndexAdapter(),
    });

    const output = await useCase.execute();

    if (output.status === 'violations') {
      for (const violation of output.violations) {
        process.stderr.write(`${violation.file}:${violation.line}: ${violation.message}\n`);
      }
      process.exit(1);
    }

    if (output.status === 'empty') {
      console.log('В модуле proto/ нет proto-файлов или Сущностей — выводить нечего.');
      process.exit(0);
    }

    if (output.status === 'no-additions') {
      process.stderr.write('Дополнений нет: черновик не отличается от базового комплекта.\n');
      process.exit(1);
    }

    for (const file of output.files) {
      console.log(`записан ${file}`);
    }
    process.exit(0);
  }

  if (documentForm) {
    // Документом: та же сборка комплекта писателем в память, файлы не записываются.
    const writer = new MemoryKitWriter();
    const output = await new ExportApplyDataKitUseCase({
      layoutSource: new DirectoryLayoutSource(exportLayoutOptions()),
      kitWriter: writer,
    }).execute({ origin: resultDir, ...(option('base-kit') === undefined ? {} : { expectsBaseKit: true }) });

    if (output.status === 'incomplete') {
      process.stderr.write(`Данные наката неполны: нет ${output.missing}\n`);
      process.exit(1);
    }

    process.stdout.write(`${JSON.stringify(kitDocument(writer.files))}\n`);
    process.exitCode = 0;
  } else {
    const dest = option('dest') as string;
    const exportUseCase = new ExportApplyDataKitUseCase({
      layoutSource: new DirectoryLayoutSource(exportLayoutOptions()),
      kitWriter: new DirectoryKitWriter(dest),
    });
    const output = await exportUseCase.execute({ origin: resultDir, ...(option('base-kit') === undefined ? {} : { expectsBaseKit: true }) });

    if (output.status === 'incomplete') {
      process.stderr.write(`Данные наката неполны: нет ${output.missing}\n`);
      process.exit(1);
    }

    console.log(`комплект записан: ${dest} (${output.manifest.files.length} файлов)`);
    process.exit(0);
  }
} catch (error) {
  if (error instanceof EnvironmentError) {
    process.stderr.write(`${error.message}\n`);
    process.exit(2);
  }
  throw error;
}

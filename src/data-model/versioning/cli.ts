// Команда «Версионирование»: node src/data-model/versioning/cli.ts
// <подкоманда> [флаги] — open, save, publish, clean, import и setup.
// Каждая подкоманда выполняет одно действие; результат — код возврата и
// одна строка JSON в стандартном выводе. Коды возврата: 0 — выполнено;
// 1 — отказ по состоянию материала; 2 — не смогла начаться: аргументы,
// имя модели вне правила, секреты, S3 недоступен или отказал в доступе,
// пакеты драйвера. Путь рабочего каталога и каталога импорта — без «..»
// и внутри корня forge.

import { parseArgs } from 'node:util';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { EnvironmentError } from '../shared/index.ts';
import { createApplyDataKitDataExport, readKitPackaging } from '../apply/index.ts';
import { insideForge } from './index.ts';
import { OpenChangeUseCase } from './application/open-change.ts';
import { SaveDraftUseCase } from './application/save-draft.ts';
import { PublishVersionUseCase } from './application/publish-version.ts';
import { CleanWorkingCopyUseCase } from './application/clean-working-copy.ts';
import { ImportModelUseCase } from './application/import-model.ts';
import { SetupUseCase } from './application/setup.ts';
import { S3Client } from './infrastructure/s3-client.ts';
import { S3BucketSetup, S3ModelStorage, S3PackagingReader, S3PackagingWriter, S3VersioningReader } from './infrastructure/s3-storage.ts';
import { UuidChangeIdGenerator } from './infrastructure/change-id.ts';
import { readS3Environment } from './infrastructure/s3-environment.ts';
import { DirectoryWorkingCopies, DirectoryWorkingFilesSource } from './infrastructure/working-copies.ts';
import type { KitDataExport } from './application/contracts.ts';

const forgeRoot = resolve(import.meta.dirname, '../../..');
const LIQUIBASE_LIBS_DIR = resolve(forgeRoot, 'liquibase_libs');

const SUBCOMMANDS = new Set(['open', 'save', 'publish', 'clean', 'import', 'setup']);
const USAGE =
  'допустимы: open --project <имя> --model <имя>, save --work <каталог>, publish --work <каталог>, clean --work <каталог>, import --project <имя> --from <каталог>, setup';

function failUsage(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

function printLine(value: object): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

const argv = process.argv.slice(2);

// Ключи доступа аргументами не принимаются — только переменными окружения.
if (argv.some((arg) => arg.startsWith('--access') || arg.startsWith('--secret'))) {
  failUsage('ключи доступа к S3 приходят переменными окружения FORGE_S3_ACCESS_KEY и FORGE_S3_SECRET_KEY, аргументами не принимаются');
}

let args: ReturnType<typeof parseArgs>;
try {
  args = parseArgs({
    args: argv,
      options: {
        project: { type: 'string' },
        model: { type: 'string' },
        work: { type: 'string' },
        from: { type: 'string' },
      },
    allowPositionals: true,
    strict: true,
  });
} catch (error) {
  failUsage(`аргументы команды не разобраны: ${error instanceof Error ? error.message : String(error)}`);
}

const [subcommand] = args.positionals;
if (subcommand === undefined || !SUBCOMMANDS.has(subcommand)) {
  failUsage(`подкоманда не задана или неизвестна: ${subcommand ?? '(пусто)'} (${USAGE})`);
}
if (args.positionals.length > 1) {
  failUsage(`лишние позиционные аргументы: ${args.positionals.slice(1).join(' ')}`);
}

function option(name: string): string | undefined {
  const value = args.values[name];
  return typeof value === 'string' ? value : undefined;
}

function requireOption(name: string, sub: string): string {
  const value = option(name);
  if (value === undefined) {
    failUsage(`${sub}: обязателен --${name}`);
  }
  return value;
}

function pathOption(name: string, sub: string): string {
  const value = requireOption(name, sub);
  if (!insideForge(value, forgeRoot)) {
    failUsage(`${sub}: путь --${name} — без «..» и внутри корня forge, получено: ${value}`);
  }
  return value;
}

/** Сборка данных комплекта над портом: только данные, без упаковки —
 *  упаковку публикация берёт из S3. Базовый комплект base/kit/ — когда он
 *  есть в рабочем каталоге: изменённое Изменение модели публикует
 *  накопительный комплект. */
function kitDataExportFor(workDir: string): KitDataExport {
  const absolute = resolve(forgeRoot, workDir);
  const baseKitDir = join(absolute, 'base', 'kit');
  return createApplyDataKitDataExport({
    resultDir: absolute,
    ...(existsSync(baseKitDir) ? { baseKitDir } : {}),
  });
}

try {
  const s3Environment = readS3Environment(process.env);
  const s3 = new S3Client({
    endpoint: s3Environment.endpoint,
    bucket: s3Environment.bucket,
    region: s3Environment.region,
    accessKey: s3Environment.accessKey,
    secretKey: s3Environment.secretKey,
  });
  const reader = new S3VersioningReader(s3);
  const storage = new S3ModelStorage(s3);
  const workingCopies = new DirectoryWorkingCopies({ forgeRoot });
  const filesSource = new DirectoryWorkingFilesSource({ forgeRoot });
  const changeIds = new UuidChangeIdGenerator();

  function publishUseCase(): PublishVersionUseCase {
    return new PublishVersionUseCase({
      storage,
      reader,
      workingCopies,
      filesSource,
      kitDataExport: kitDataExportFor,
      packaging: new S3PackagingReader(s3),
      sha256: (bytes) => createHash('sha256').update(bytes).digest('hex'),
    });
  }

  type CliOutput = { readonly status: string; readonly reason?: undefined } | { readonly status: 'refused'; readonly reason: string };

  let output: CliOutput;

  switch (subcommand) {
    case 'open': {
      output = await new OpenChangeUseCase({ reader, workingCopies, changeIds }).execute({
        project: requireOption('project', 'open'),
        model: requireOption('model', 'open'),
      });
      break;
    }
    case 'save': {
      output = await new SaveDraftUseCase({ storage, workingCopies, filesSource }).execute({
        workDir: pathOption('work', 'save'),
      });
      break;
    }
    case 'publish': {
      output = await publishUseCase().execute({ workDir: pathOption('work', 'publish') });
      break;
    }
    case 'clean': {
      output = await new CleanWorkingCopyUseCase({ workingCopies }).execute({
        workDir: pathOption('work', 'clean'),
      });
      break;
    }
    case 'import': {
      // Импорт публикует первую Версию модели проекта целиком — все пакеты
      // каталога; модель в аргументах не задаётся.
      if (option('model') !== undefined) {
        failUsage(`import: модель не задаётся — импорт публикует проект со всеми пакетами каталога (${USAGE})`);
      }
      output = await new ImportModelUseCase({
        reader,
        workingCopies,
        filesSource,
        changeIds,
        publish: publishUseCase(),
      }).execute({
        project: requireOption('project', 'import'),
        from: pathOption('from', 'import'),
      });
      break;
    }
    default: {
      output = await new SetupUseCase({
        bucketSetup: new S3BucketSetup(s3),
        packaging: { read: () => readKitPackaging(LIQUIBASE_LIBS_DIR) },
        packagingWriter: new S3PackagingWriter(s3),
      }).execute();
      break;
    }
  }

  if (output.status === 'refused') {
    process.stderr.write(`${output.reason}\n`);
    process.exitCode = 1;
  } else {
    printLine(output);
    process.exitCode = 0;
  }
} catch (error) {
  if (error instanceof EnvironmentError) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 2;
  } else if (error instanceof Error && (error.message.startsWith('имя модели') || error.message.startsWith('имя проекта') || error.message.startsWith('идентификатор'))) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 2;
  } else {
    process.stderr.write(`Команда аварийно завершилась: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
  }
}

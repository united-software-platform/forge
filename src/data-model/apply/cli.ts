// Команда «Вывод данных наката»: аргумент — каталог результата (по умолчанию
// текущий): моделируемый проект для вывода или каталог результата для экспорта
// комплекта. Подкоманда export собирает комплект Данных наката в --dest.
// Коды возврата: 0 — успех и пустой модуль, 1 — нарушения и неполные Данные
// наката, 2 — ошибка окружения и неверный вызов (D9, экспорт комплекта).

import { resolve } from 'node:path';
import { ApplyDataOutputUseCase } from './application/apply-data-output-use-case.ts';
import { ExportApplyDataKitUseCase } from './application/export-apply-data-kit-use-case.ts';
import { EnvironmentError } from '../shared/index.ts';
import { createModelReader } from '../index.ts';
import { createConfigReader } from '../index.ts';
import { DirectoryResultWriter } from './infrastructure/result-writer.ts';
import { DirectoryLayoutSource } from './infrastructure/kit/source.ts';
import { DirectoryKitWriter } from './infrastructure/kit/writer.ts';
import { LiquibaseChangelogAdapter } from './infrastructure/liquibase/adapter.ts';
import { OpensearchIndexAdapter } from './infrastructure/opensearch/adapter.ts';
import { SystemClock } from './infrastructure/system-clock.ts';

interface ExportArgs {
  readonly dest: string;
}

/** Разбор вызова: каталог результата, режим вывода или флаги экспорта.
 *  Возвращает undefined, когда вызов неверен — сообщение уже напечатано. */
function parseArgs(argv: readonly string[]): { resultDir: string } | { resultDir: string; exportArgs: ExportArgs } | undefined {
  const resultDir = resolve(argv[0] ?? '.');
  const subcommand = argv[1];
  if (subcommand === undefined) {
    return { resultDir };
  }
  if (subcommand !== 'export') {
    process.stderr.write(`неизвестная подкоманда или флаг: ${subcommand}; вызов: cli.ts <проект> [export --dest <каталог комплекта>]\n`);
    return undefined;
  }
  let dest: string | undefined;
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dest' && i + 1 < argv.length) {
      dest = resolve(argv[i + 1]);
      i += 1;
    } else {
      process.stderr.write(`неизвестный флаг: ${arg}; экспорт: cli.ts <каталог результата> export --dest <каталог комплекта>\n`);
      return undefined;
    }
  }
  if (dest === undefined) {
    process.stderr.write('экспорту нужен каталог комплекта: cli.ts <каталог результата> export --dest <каталог комплекта>\n');
    return undefined;
  }
  return { resultDir, exportArgs: { dest } };
}

const args = parseArgs(process.argv.slice(2));
if (args === undefined) {
  process.exit(2);
}

try {
  if (!('exportArgs' in args)) {
    const useCase = new ApplyDataOutputUseCase({
      modelReader: createModelReader(args.resultDir),
      configReader: createConfigReader(args.resultDir),
      resultWriter: new DirectoryResultWriter(args.resultDir),
      clock: new SystemClock(),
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

    for (const file of output.files) {
      console.log(`записан ${file}`);
    }
    process.exit(0);
  }

  const exportUseCase = new ExportApplyDataKitUseCase({
    layoutSource: new DirectoryLayoutSource({
      resultDir: args.resultDir,
      liquibaseLibsDir: resolve('liquibase_libs'),
    }),
    kitWriter: new DirectoryKitWriter(args.exportArgs.dest),
  });
  const output = await exportUseCase.execute({ origin: args.resultDir });

  if (output.status === 'incomplete') {
    process.stderr.write(`Данные наката неполны: нет ${output.missing}\n`);
    process.exit(1);
  }

  console.log(`комплект записан: ${args.exportArgs.dest} (${output.manifest.files.length} файлов)`);
  process.exit(0);
} catch (error) {
  if (error instanceof EnvironmentError) {
    process.stderr.write(`${error.message}\n`);
    process.exit(2);
  }
  throw error;
}

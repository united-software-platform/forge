// Команда «Вывод данных наката»: аргумент — каталог моделируемого проекта
// (по умолчанию текущий). Коды возврата: 0 — успех и пустой модуль,
// 1 — нарушения, 2 — ошибка окружения (D9).

import { resolve } from 'node:path';
import { ApplyDataOutputUseCase } from './application/apply-data-output-use-case.ts';
import { EnvironmentError } from '../data-model/application/errors.ts';
import { BufModelReader } from '../data-model/infrastructure/buf-model-reader.ts';
import { ForgeConfigReader } from '../data-model/infrastructure/forge-config-reader.ts';
import { DirectoryResultWriter } from './infrastructure/result-writer.ts';
import { LiquibaseChangelogAdapter } from './infrastructure/liquibase/adapter.ts';
import { OpensearchIndexAdapter } from './infrastructure/opensearch/adapter.ts';

const projectDir = resolve(process.argv[2] ?? '.');

const useCase = new ApplyDataOutputUseCase({
  modelReader: new BufModelReader(projectDir),
  configReader: new ForgeConfigReader(projectDir),
  resultWriter: new DirectoryResultWriter(projectDir),
  postgresqlAdapter: new LiquibaseChangelogAdapter(),
  opensearchAdapter: new OpensearchIndexAdapter(),
});

try {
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
} catch (error) {
  if (error instanceof EnvironmentError) {
    process.stderr.write(`${error.message}\n`);
    process.exit(2);
  }
  throw error;
}

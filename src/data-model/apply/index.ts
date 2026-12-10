// Публичный вход контекста «Накат»: прямой словарь типов, правило имён
// схемы БД и сценарий экспорта комплекта Данных наката. Импорт внутренних
// файлов контекста из другого контекста запрещён — только отсюда.

import { ExportApplyDataKitUseCase } from './application/export-apply-data-kit-use-case.ts';
import { DirectoryLayoutSource } from './infrastructure/kit/source.ts';
import { DirectoryKitWriter } from './infrastructure/kit/writer.ts';

export { postgresColumnType } from './domain/postgresql.ts';
export { opensearchPropertyType } from './domain/opensearch.ts';
export { schemaName } from './domain/naming.ts';
export { VersionTimestamp } from './domain/version-timestamp.ts';
export { ExportApplyDataKitUseCase } from './application/export-apply-data-kit-use-case.ts';
export type { ExportApplyDataKitOutput } from './application/export-apply-data-kit-use-case.ts';
export type {
  ApplyDataLayout,
  ApplyDataLayoutSource,
  KitApplyCommand,
  KitContents,
  KitConsumerParameter,
  KitFile,
  KitManifest,
  KitManifestEntry,
  KitWriter,
} from './application/contracts.ts';

/** Сборка сценария экспорта комплекта с файловыми реализациями портов:
 *  раскладка читается из каталога результата (проект или снимок), пакеты
 *  драйвера — из liquibase_libs/ каталога запуска, комплект пишется в dest. */
export function createApplyDataKitExport(options: {
  readonly resultDir: string;
  readonly liquibaseLibsDir: string;
  readonly destDir: string;
}): ExportApplyDataKitUseCase {
  return new ExportApplyDataKitUseCase({
    layoutSource: new DirectoryLayoutSource(options),
    kitWriter: new DirectoryKitWriter(options.destDir),
  });
}

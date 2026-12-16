// Публичный вход контекста «Накат»: прямой словарь типов, правило имён
// схемы БД и сценарий экспорта комплекта Данных наката; координаты
// Проверочной базы данных, правило исхода отказа Liquibase и фабрика
// репетиции применения — их берёт «Сверка» для Сверки 2. Импорт внутренних
// файлов контекста из другого контекста запрещён — только отсюда.

import { resolve } from 'node:path';
import { ExportApplyDataKitUseCase } from './application/export-apply-data-kit-use-case.ts';
import type { ExportApplyDataKitOutput } from './application/export-apply-data-kit-use-case.ts';
import type { ApplyRehearsal, KitFile, RunOutput } from './application/contracts.ts';
import { VerificationDatabaseName, VerificationIndexPrefix } from './domain/verification-database.ts';
import { DirectoryLayoutSource } from './infrastructure/kit/source.ts';
import { DirectoryKitWriter } from './infrastructure/kit/writer.ts';
import { MemoryKitWriter } from './infrastructure/kit/memory-writer.ts';
import { readServiceEnvironment } from './infrastructure/verification-database/environment.ts';
import { PostgresqlAdminVerificationDatabase } from './infrastructure/verification-database/postgresql-admin.ts';
import { OpensearchVerificationIndices } from './infrastructure/verification-database/opensearch-indices.ts';
import { LiquibaseMigrations } from './infrastructure/verification-database/liquibase-migrations.ts';
import { DirectoryApplyDataSource } from './infrastructure/verification-database/apply-data-source.ts';
import { DirectoryBaseKitMaterial } from './infrastructure/base-kit-source.ts';

export { postgresColumnType } from './domain/postgresql.ts';
export { opensearchPropertyType } from './domain/opensearch.ts';
export { schemaName } from './domain/naming.ts';
export { VersionTimestamp } from './domain/version-timestamp.ts';
export { VerificationDatabaseName, VerificationIndexPrefix } from './domain/verification-database.ts';
export { migrationFailureKind, tailOutput } from './domain/migration-failure.ts';
export type { MigrationFailureKind, MigrationRun } from './domain/migration-failure.ts';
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
export type {
  ApplyDataSource,
  ApplyRehearsal,
  IndexFile,
  MigrationCommand,
  Migrations,
  RunOutput,
  SearchIndices,
  VerificationDatabase,
  VerificationRunInput,
  VerificationRunOutput,
} from './application/contracts.ts';

/** Корень forge — каталог запуска Liquibase и база путей сообщений. */
const forgeRoot = resolve(import.meta.dirname, '../../..');

/** Сборка сценария экспорта комплекта с файловыми реализациями портов:
 *  раскладка читается из каталога результата (проект или снимок), пакеты
 *  драйвера — из liquibase_libs/ каталога запуска, комплект пишется в dest;
 *  с базовым комплектом — накопительная сборка. */
export function createApplyDataKitExport(options: {
  readonly resultDir: string;
  readonly liquibaseLibsDir: string;
  readonly destDir: string;
  readonly baseKitDir?: string;
}): ExportApplyDataKitUseCase {
  return new ExportApplyDataKitUseCase({
    layoutSource: new DirectoryLayoutSource(options),
    kitWriter: new DirectoryKitWriter(options.destDir),
  });
}

/** Сборка комплекта в память — для операции «Версионирование»: та же
 *  проверка полноты Данных наката и та же сборка, файлы остаются в памяти,
 *  на диск ничего не пишется; с базовым комплектом — накопительная сборка. */
export function createApplyDataKitMemoryExport(options: {
  readonly resultDir: string;
  readonly liquibaseLibsDir: string;
  readonly baseKitDir?: string;
}): {
  assemble(input: { readonly origin: string; readonly expectsBaseKit?: boolean }): Promise<ExportApplyDataKitOutput>;
  files(): readonly KitFile[];
} {
  const writer = new MemoryKitWriter();
  const useCase = new ExportApplyDataKitUseCase({
    layoutSource: new DirectoryLayoutSource(options),
    kitWriter: writer,
  });
  return {
    assemble: (input) => useCase.execute(input),
    files: () => writer.files,
  };
}

/** Сборка репетиции применения над механизмами «Наката»: проверки без
 *  изменения состояния — ими «Сверка» проводит Сверку 2, не дублируя
 *  работу с Liquibase и OpenSearch. */
export function createApplyRehearsal(options: {
  readonly projectDir: string;
  readonly database: string;
  readonly indexPrefix: string;
  readonly output: RunOutput;
  readonly env: NodeJS.ProcessEnv;
}): ApplyRehearsal {
  const databaseName = VerificationDatabaseName.from(options.database);
  const indexPrefix = VerificationIndexPrefix.from(options.indexPrefix);
  const serviceEnv = readServiceEnvironment(options.env);
  const verificationDatabase = new PostgresqlAdminVerificationDatabase({
    host: '127.0.0.1',
    port: serviceEnv.pgPort,
    user: 'postgres',
    password: serviceEnv.postgresPassword,
    database: databaseName.value,
  });
  const indices = new OpensearchVerificationIndices({
    host: '127.0.0.1',
    port: serviceEnv.osPort,
    adminPassword: serviceEnv.opensearchAdminPassword,
    indexPrefix: indexPrefix.value,
  });
  const migrations = new LiquibaseMigrations({
    forgeRoot,
    projectDir: options.projectDir,
    host: '127.0.0.1',
    port: serviceEnv.pgPort,
    user: 'postgres',
    password: serviceEnv.postgresPassword,
    database: databaseName.value,
    output: options.output,
  });
  const dataSource = new DirectoryApplyDataSource({ forgeRoot, projectDir: options.projectDir });
  return {
    requireDatabase: () => verificationDatabase.requireTarget(),
    previewMigrations: () => migrations.run('update-sql'),
    listIndices: () => indices.list(),
    readIndexFiles: async () => (await dataSource.read()).indices,
    readMappingFiles: async () => (await dataSource.read()).mappings,
  };
}

/** Материал базового комплекта для Сверки 2: корневой changelog обязан быть;
 *  возвращает имена его индексов — какие индексы на цели ожидаемы. */
export async function readBaseKitIndices(baseKitDir: string): Promise<readonly string[]> {
  const material = await new DirectoryBaseKitMaterial(resolve(baseKitDir)).read();
  return material.indices.map((file) => file.name);
}

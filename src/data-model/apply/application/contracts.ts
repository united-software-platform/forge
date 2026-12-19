// Контракты Приложения: сценарий «Вывод данных наката», порты записи результата,
// часы и контракты адаптеров целей; сценарии Наката в Проверочную базу данных —
// порты служебного подключения, индексов, миграций и вывода; реализации живут
// в Инфраструктуре [CLAR-010..012]. Чтение модели и конфигурации — общие
// контракты src/data-model/.

import type { DomainModel } from '../../index.ts';
import type { VersionTimestamp } from '../domain/version-timestamp.ts';
import type { ModelAdditions } from '../domain/model-additions.ts';
import type { ChangesetFile } from '../domain/generated-changesets.ts';
import type { MigrationRun } from '../domain/migration-failure.ts';
import type {
  VerificationDatabaseName,
  VerificationIndexPrefix,
} from '../domain/verification-database.ts';

/** Файл каталога результата: путь относительно apply-data/ и содержимое. */
export interface ResultFile {
  readonly path: string;
  readonly content: string;
}

/** Порт записи каталога результата. */
export interface ResultWriter {
  write(files: readonly ResultFile[]): Promise<void>;
}

/** Порт часов: текущий момент для базовой отметки имён файлов changeset. */
export interface Clock {
  now(): Date;
}

/** Порт чтения базового комплекта: changeset changelogs/objects/ — перечень
 *  уже сгенерированного. Чтение файлов — Инфраструктура. */
export interface BaseKitSource {
  read(): Promise<readonly ChangesetFile[]>;
}

/** Контракт адаптера реляционной цели: базовая отметка — из часов Инструмента;
 *  дополнения изменённого черновика — только они и рендерятся. */
export interface PostgresqlTargetAdapter {
  render(
    model: DomainModel,
    target: { readonly schema: string },
    baseTimestamp: VersionTimestamp,
    additions?: ModelAdditions,
  ): readonly ResultFile[];
}

/** Контракт адаптера поисковой цели: полные Index JSON и — с дополнениями —
 *  файлы дополнений mapping существующих индексов. */
export interface OpensearchTargetAdapter {
  render(
    model: DomainModel,
    target: { readonly indexPrefix: string },
    additions?: ModelAdditions,
  ): readonly ResultFile[];
}

/** Файл комплекта: относительный путь внутри комплекта и содержимое байт. */
export interface KitFile {
  readonly path: string;
  readonly bytes: Uint8Array;
}

/** Раскладка, из которой собирается комплект: файлы Данных наката каталога
 *  результата, пакеты драйвера PostgreSQL каталога запуска forge и — с базовым
 *  комплектом — его файлы: changeset прежней Версии модели, её Index JSON
 *  и дополнения mapping. */
export interface ApplyDataLayout {
  readonly dataFiles: readonly KitFile[];
  readonly driverFiles: readonly KitFile[];
  readonly baseKitFiles?: readonly KitFile[];
}

/** Порт источника раскладки: прочитать файлы Данных наката и пакеты драйвера.
 *  Пакеты не подготовлены — ошибка окружения с подсказкой о подготовке. */
export interface ApplyDataLayoutSource {
  read(): Promise<ApplyDataLayout>;
}

/** Состав комплекта для писателя: происхождение и копируемые файлы. */
export interface KitContents {
  readonly origin: string;
  readonly dataFiles: readonly KitFile[];
  readonly driverFiles: readonly KitFile[];
  readonly baseKitFiles?: readonly KitFile[];
}

/** Файлы данных комплекта: Данные наката каталога результата и — с базовым
 *  комплектом — его файлы; упаковки здесь нет — её публикация берёт из S3. */
export interface KitDataLayout {
  readonly dataFiles: readonly KitFile[];
  readonly baseKitFiles?: readonly KitFile[];
}

/** Порт источника данных комплекта: прочитать файлы Данных наката — без
 *  упаковки, локальные пакеты драйвера не нужны. */
export interface KitDataSource {
  read(): Promise<KitDataLayout>;
}

/** Порт сборки данных комплекта: слияние с базовым комплектом и корневой
 *  changelog — без упаковки и манифеста. */
export interface KitDataAssembler {
  assemble(contents: KitDataLayout): readonly KitFile[];
}

/** Упаковка комплекта: файлы упаковки — README.md, apply.sh, kit.json
 *  и liquibase_libs/** — и сумма описания kit.json, именующая каталог. */
export interface KitPackaging {
  readonly files: readonly KitFile[];
  readonly sha256: string;
}

/** Запись манифеста: путь файла внутри комплекта, контрольная сумма и размер. */
export interface KitManifestEntry {
  readonly path: string;
  readonly sha256: string;
  readonly size: number;
}

/** Команда наката цели из манифеста. */
export interface KitApplyCommand {
  readonly target: string;
  readonly command: string;
}

/** Параметр потребителя из манифеста: задаётся окружением при накате. */
export interface KitConsumerParameter {
  readonly name: string;
  readonly description: string;
  readonly required: boolean;
}

/** Манифест комплекта: происхождение, файлы с контрольными суммами,
 *  команды наката по целям и параметры потребителя. */
export interface KitManifest {
  readonly origin: string;
  readonly files: readonly KitManifestEntry[];
  readonly applyCommands: readonly KitApplyCommand[];
  readonly consumerParameters: readonly KitConsumerParameter[];
}

/** Порт писателя комплекта: записывает файлы байт-в-байт, собирает
 *  манифест, инструкцию и сценарий наката; возвращает манифест. */
export interface KitWriter {
  write(contents: KitContents): Promise<KitManifest>;
}

/** Файл документа комплекта: путь относительно комплекта, размер и
 *  контрольная сумма; содержимое — текстом, у двоичного файла — байты в Base64. */
export type KitDocumentFile = {
  readonly path: string;
  readonly size: number;
  readonly sha256: string;
} & ({ readonly content: string } | { readonly contentBase64: string });

/** Документ комплекта: комплект одним документом — для передачи по потоку. */
export interface KitDocument {
  readonly files: readonly KitDocumentFile[];
}

/** Порт служебного подключения к Проверочной базе данных: состояние
 *  PostgreSQL от имени служебной базы postgres. Недоступная служба,
 *  неподготовленная база и неудавшийся отказ — ошибки окружения. */
export interface VerificationDatabase {
  /** Служба отвечает на служебное подключение. */
  checkConnection(): Promise<void>;
  /** Целевая база отвечает на подключение; неподготовленная — ошибка
   *  окружения с подсказкой выполнить подготовку. */
  requireTarget(): Promise<void>;
  /** Пересоздание: DROP DATABASE … WITH (FORCE), затем CREATE DATABASE. */
  recreate(): Promise<void>;
  /** Удаление базы. */
  drop(): Promise<void>;
  /** Базы нет в каталоге pg_database; true — база отсутствует. */
  absent(): Promise<boolean>;
}

/** Порт индексов OpenSearch Проверочной базы данных. Перечень — только
 *  несистемные индексы с префиксом; неудачные удаление, создание
 *  и дополнение mapping — ошибки с кодом HTTP и телом ответа. */
export interface SearchIndices {
  list(): Promise<readonly string[]>;
  remove(indexName: string): Promise<void>;
  create(indexName: string, body: string): Promise<void>;
  /** Дополнение mapping существующего индекса: PUT /<индекс>/_mapping. */
  applyMapping(indexName: string, body: string): Promise<void>;
}

/** Команда Liquibase над корневым changelogом Данных наката. */
export type MigrationCommand = 'update' | 'update-sql';

/** Порт миграций Liquibase: код возврата и весь вывод; поток печатается
 *  в вывод по мере появления. Корневой changelog — Данных наката каталога
 *  проекта или базового комплекта, когда вызов его касается. */
export interface Migrations {
  run(command: MigrationCommand, options?: { readonly baseKit?: boolean }): Promise<MigrationRun>;
}

/** Index JSON Данных наката: имя индекса без префикса — из имени файла. */
export interface IndexFile {
  readonly name: string;
  readonly body: string;
}

/** Данные наката каталога проекта: Index JSON и дополнения mapping —
 *  по именам файлов, путь каждого относительно apply-data/. */
export interface ApplyDataFiles {
  readonly indices: readonly IndexFile[];
  readonly mappings: readonly IndexFile[];
}

/** Порт источника Данных наката каталога проекта: корневой changelog
 *  обязан читаться, Index JSON и дополнения mapping — перечни по именам
 *  файлов; отсутствие — ошибка окружения с подсказкой вывести Данные
 *  наката. */
export interface ApplyDataSource {
  read(): Promise<ApplyDataFiles>;
}

/** Материал базового комплекта для Наката в Проверочную базу данных:
 *  корневой changelog и Index JSON — цель приводится к базовой Версии
 *  модели. Неполный комплект — ошибка окружения до обращения к службам. */
export interface BaseKitMaterial {
  readonly changelogFile: string;
  readonly indices: readonly IndexFile[];
}

/** Порт вывода: итоговые строки сценариев и поток Liquibase — по мере
 *  появления. */
export interface RunOutput {
  out(text: string): void;
  err(text: string): void;
}

/** Репетиция применения над механизмами «Наката» — то, что «Сверка»
 *  берёт через публичный вход: проверки без изменения состояния. */
export interface ApplyRehearsal {
  requireDatabase(): Promise<void>;
  previewMigrations(): Promise<MigrationRun>;
  listIndices(): Promise<readonly string[]>;
  readIndexFiles(): Promise<readonly IndexFile[]>;
  readMappingFiles(): Promise<readonly IndexFile[]>;
}

/** Вход сценариев Наката в Проверочную базу данных: координаты — имя базы
 *  и префикс индексов, порты служб — для сообщений вывода. */
export interface VerificationRunInput {
  readonly database: VerificationDatabaseName;
  readonly indexPrefix: VerificationIndexPrefix;
  readonly postgresqlPort: number;
  readonly opensearchPort: number;
}

/** Выход сценария трёх видов: done — выполнено (код 0); not-applied —
 *  отрицательный результат (код 1); третий вид — ошибка окружения
 *  EnvironmentError, бросается (код 2). */
export type VerificationRunOutput =
  | { readonly status: 'done' }
  | { readonly status: 'not-applied' };

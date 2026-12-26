// Контракты Приложения операции «Версионирование»: чтение хранилища —
// действующий манифест в корне адреса проекта и файлы Версии модели
// по областям с проверкой сумм [CQRS-003], рабочие каталоги запуска,
// источник файлов каталога, сборка данных комплекта — из публичного входа
// «Наката» — чтение упаковки комплекта и подготовка бакета. Реализации
// портов живут в Инфраструктуре [CLAR-010..012].

import type { PublishedVersion, StoredFile } from '../domain/versioning.ts';
import type { AssembleKitDataOutput, KitPackaging, KitPackagingDescription } from '../../apply/index.ts';
import type { ProjectModel } from '../../index.ts';

/** Порт чтения хранилища: действующий манифест — models/<проект>/
 *  manifest.json — и файлы Версии модели по областям с проверкой сумм;
 *  null — манифеста нет, проект не опубликован. Прежние раскладки
 *  не читаются. */
export interface VersioningReader {
  readManifest(project: string): Promise<PublishedVersion | null>;
  readAreaFiles(project: string, area: 'model' | 'kit'): Promise<readonly StoredFile[] | null>;
}

/** Запись рабочего каталога .forge-work.json: проект, идентификатор
 *  Изменения модели и суммы манифеста — базовой Версии модели при открытии
 *  и публикации этого Изменения модели. Модель записи — модель, с которой
 *  открыто Изменение: формирование пишет в её пакет; у импорта её нет. */
export interface WorkingCopyRecord {
  readonly project: string;
  readonly model?: string;
  readonly changeId: string;
  readonly baseManifestSha256?: string;
  readonly publishedManifestSha256?: string;
}

/** Порт рабочих каталогов запуска: создание в .tmp/model-work/, запись
 *  файлов, чтение записи, отметка публикации и удаление [CLAR-006]. */
export interface WorkingCopies {
  create(input: {
    readonly project: string;
    readonly model?: string;
    readonly changeId: string;
    readonly baseManifestSha256?: string;
  }): Promise<{ readonly workDir: string }>;
  record(workDir: string): Promise<WorkingCopyRecord | null>;
  markPublished(workDir: string, manifestSha256: string): Promise<void>;
  writeFiles(workDir: string, files: readonly StoredFile[]): Promise<void>;
  remove(workDir: string): Promise<void>;
}

/** Порт источника файлов каталога: модуль модели и Данные наката рабочего
 *  каталога запуска — путь относительно корня forge, файлы с путями
 *  относительно каталога. */
export interface WorkingFilesSource {
  moduleModelFiles(workDir: string): Promise<readonly StoredFile[]>;
  applyDataFiles(workDir: string): Promise<readonly StoredFile[]>;
}

/** Порт сборки данных комплекта — публичный вход «Наката»: данные без
 *  упаковки, та же проверка полноты Данных наката и то же накопление
 *  базового комплекта; локальные пакеты драйвера не нужны. */
export interface KitDataExport {
  execute(input: { readonly expectsBaseKit?: boolean }): Promise<AssembleKitDataOutput>;
}

/** Порт чтения упаковки комплекта из хранилища: kit/current.json называет
 *  действующую упаковку суммой описания kit.json; порт читает описание
 *  и сверяет файлы упаковки по суммам. null — упаковка не подготовлена:
 *  нет kit/current.json. */
export interface PackagingReader {
  readCurrent(): Promise<{ readonly sha256: string; readonly description: KitPackagingDescription } | null>;
}

/** Порт подготовки бакета: создать, если нет; поставить правило lifecycle —
 *  тег forge-kind=draft, семь дней, — идемпотентно чтением перед записью;
 *  already — правило уже стояло. */
export interface BucketSetup {
  ensure(): Promise<'created' | 'exists'>;
  ensureLifecycle(): Promise<'set' | 'already'>;
}

/** Порт чтения упаковки текущего forge: шаблоны «Наката» и локальные
 *  liquibase_libs/. Пакеты не подготовлены — ошибка окружения с командой
 *  подготовки (код 2). */
export interface PackagingSource {
  read(): Promise<KitPackaging>;
}

/** Порт записи упаковки в S3: файлы под суммой описания kit.json,
 *  kit/current.json — последним; та же сумма — без записи файлов. */
export interface PackagingWriter {
  write(packaging: KitPackaging): Promise<void>;
}

/** Порт генерации идентификаторов Изменения модели. */
export interface ChangeIdGenerator {
  next(): string;
}

/** Ответ загрузки Модели проекта: дерево и путь рабочего каталога —
 *  относительно корня forge, лежит в .tmp/model-work/ и игнорируется git;
 *  каталог убирает вызвавший, нагрузив им свои правки. */
export interface ProjectModelLoaded {
  readonly projectModel: ProjectModel;
  readonly workDir: string;
}

/** Порт загрузки Модели проекта: по имени проекта-потребителя читает
 *  манифест и файлы области model/ из S3 со сверкой сумм, пишет их
 *  в рабочий каталог, разбирает модуль читателем корня и возвращает
 *  собранное дерево; в S3 — только чтение. Отказы — исключения
 *  с причиной: имя проекта вне правила (до обращения к S3), проект
 *  не опубликован, манифест иной раскладки, модуль с нарушениями,
 *  S3 недоступен; при отказе рабочий каталог убран [CLAR-008]. */
export interface ProjectModelLoader {
  load(input: { readonly project: string }): Promise<ProjectModelLoaded>;
}

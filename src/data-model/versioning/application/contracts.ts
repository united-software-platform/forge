// Контракты Приложения операции «Версионирование»: чтение хранилища —
// последняя Версия модели и файлы Версии модели по манифесту [CQRS-003],
// рабочие каталоги запуска, источник файлов каталога, сборка данных
// комплекта — из публичного входа «Наката» — чтение упаковки комплекта
// и подготовка бакета. Реализации портов живут в Инфраструктуре
// [CLAR-010..012].

import type { StoredFile } from '../domain/versioning.ts';
import type { AssembleKitDataOutput, KitPackaging, KitPackagingDescription } from '../../apply/index.ts';

/** Последняя Версия модели: номер и контрольная сумма манифеста версии. */
export interface LatestVersion {
  readonly version: number;
  readonly manifestSha256: string;
}

/** Порт чтения хранилища: model/latest.json и файлы Версии модели
 *  по манифесту раскладки 3 — каждый файл читается по ключу манифеста
 *  от корня бакета, с проверкой контрольных сумм каждого файла. null —
 *  Версии модели нет. Прежние раскладки читает только мост Рабочего
 *  процесса. */
export interface VersioningReader {
  latestVersion(project: string, model: string): Promise<LatestVersion | null>;
  readVersionFiles(project: string, model: string, version: number, area: 'model' | 'kit'): Promise<readonly StoredFile[] | null>;
}

/** Запись рабочего каталога .forge-work.json: проект, модель, идентификатор
 *  Изменения модели, базовая и опубликованная Версии модели. */
export interface WorkingCopyRecord {
  readonly project: string;
  readonly model: string;
  readonly changeId: string;
  readonly baseVersion?: number;
  readonly publishedVersion?: number;
  readonly publishedSha256?: string;
}

/** Порт рабочих каталогов запуска: создание в .tmp/model-work/, запись
 *  файлов, чтение записи, отметка публикации и удаление [CLAR-006]. */
export interface WorkingCopies {
  create(input: {
    readonly project: string;
    readonly model: string;
    readonly changeId: string;
    readonly baseVersion?: number;
  }): Promise<{ readonly workDir: string }>;
  record(workDir: string): Promise<WorkingCopyRecord | null>;
  markPublished(workDir: string, version: number, manifestSha256: string): Promise<void>;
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

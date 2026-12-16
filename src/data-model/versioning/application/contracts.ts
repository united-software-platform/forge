// Контракты Приложения операции «Версионирование»: чтение хранилища —
// последняя Версия модели и файлы Версии модели по манифесту [CQRS-003],
// рабочие каталоги запуска, источник файлов каталога, сборка комплекта
// Данных наката в память — из публичного входа «Наката» — и подготовка
// бакета. Реализации портов живут в Инфраструктуре [CLAR-010..012].

import type { StoredFile } from '../domain/versioning.ts';
import type { ExportApplyDataKitOutput, KitFile } from '../../apply/index.ts';

/** Последняя Версия модели: номер и контрольная сумма манифеста версии. */
export interface LatestVersion {
  readonly version: number;
  readonly manifestSha256: string;
}

/** Порт чтения хранилища: latest.json и файлы Версии модели по манифесту —
 *  каждый файл читается по ключу манифеста, поддерживаются обе раскладки
 *  (с историей наката и прежняя), с проверкой контрольных сумм каждого
 *  файла. null — Версии модели нет. */
export interface VersioningReader {
  latestVersion(model: string): Promise<LatestVersion | null>;
  readVersionFiles(model: string, version: number, area: 'model' | 'kit'): Promise<readonly StoredFile[] | null>;
}

/** Запись рабочего каталога .forge-work.json: модель, идентификатор
 *  Изменения модели, базовая и опубликованная Версии модели. */
export interface WorkingCopyRecord {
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

/** Порт сборки комплекта Данных наката в память — публичный вход «Наката»:
 *  та же проверка полноты, файлы комплекта без записи на диск. */
export interface KitMemoryExport {
  assemble(input: { readonly origin: string }): Promise<ExportApplyDataKitOutput>;
  files(): readonly KitFile[];
}

/** Порт подготовки бакета: создать, если нет; exists — уже был. */
export interface BucketSetup {
  ensure(): Promise<'created' | 'exists'>;
}

/** Порт генерации идентификаторов Изменения модели. */
export interface ChangeIdGenerator {
  next(): string;
}

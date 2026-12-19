// Публичный вход операции «Версионирование»: типы домена — имя модели,
// идентификатор Изменения модели, номер Версии модели, манифест версии,
// ссылка, файлы хранилища и контракт записи хранилища — и контракты
// Приложения: чтение хранилища, рабочие каталоги запуска, сборка данных
// комплекта, чтение упаковки, подготовка бакета. Импорт внутренних файлов
// операции из другого контекста запрещён — только отсюда.

export { ChangeId, ModelAddress, ModelName, ProjectName, VersionNumber, entryKeyOf, insideForge, missingPublishPart, packagingKeyOf, referenceOf, storageKeyOf } from './domain/versioning.ts';
export type {
  DraftSnapshot,
  ModelStorage,
  PublishedVersion,
  Reference,
  StoredFile,
  VersionManifest,
  VersionManifestEntry,
  VersionPackaging,
  VersionSnapshot,
} from './domain/versioning.ts';
export type {
  BucketSetup,
  ChangeIdGenerator,
  KitDataExport,
  LatestVersion,
  PackagingReader,
  VersioningReader,
  WorkingCopyRecord,
  WorkingCopies,
  WorkingFilesSource,
} from './application/contracts.ts';

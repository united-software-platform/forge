// Публичный вход операции «Версионирование»: типы домена — имя модели,
// идентификатор Изменения модели, номер Версии модели, манифест версии,
// ссылка, файлы хранилища и контракт записи хранилища — и контракты
// Приложения: чтение хранилища, рабочие каталоги запуска, сборка комплекта
// в память, подготовка бакета. Импорт внутренних файлов операции из другого
// контекста запрещён — только отсюда.

export { ChangeId, ModelName, VersionNumber, entryKeyOf, insideForge, missingPublishPart, referenceOf, storageKeyOf } from './domain/versioning.ts';
export type {
  DraftSnapshot,
  ModelStorage,
  PublishedVersion,
  Reference,
  StoredFile,
  VersionManifest,
  VersionManifestEntry,
  VersionSnapshot,
} from './domain/versioning.ts';
export type {
  BucketSetup,
  ChangeIdGenerator,
  KitMemoryExport,
  LatestVersion,
  VersioningReader,
  WorkingCopyRecord,
  WorkingCopies,
  WorkingFilesSource,
} from './application/contracts.ts';

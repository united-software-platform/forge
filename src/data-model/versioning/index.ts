// Публичный вход операции «Версионирование»: типы домена — имя модели,
// идентификатор Изменения модели, манифест раскладки 4, ссылка, файлы
// хранилища и контракт записи хранилища — и контракты Приложения: чтение
// хранилища, рабочие каталоги запуска, сборка данных комплекта, чтение
// упаковки, подготовка бакета. Импорт внутренних файлов операции из другого
// контекста запрещён — только отсюда.

export { ChangeId, LAYOUT, ModelAddress, ModelName, PROTO_VERSION, ProjectName, insideForge, kitPathOf, missingPublishPart, packagingKeyOf, referenceOf, storageKeyOf } from './domain/versioning.ts';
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
  PackagingReader,
  VersioningReader,
  WorkingCopyRecord,
  WorkingCopies,
  WorkingFilesSource,
} from './application/contracts.ts';

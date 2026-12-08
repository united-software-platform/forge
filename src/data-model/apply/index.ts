// Публичный вход контекста «Накат»: прямой словарь типов и правило имён
// схемы БД. Импорт внутренних файлов контекста из другого контекста
// запрещён — только отсюда.

export { postgresColumnType } from './domain/postgresql.ts';
export { opensearchPropertyType } from './domain/opensearch.ts';
export { schemaName } from './domain/naming.ts';
export { VersionTimestamp } from './domain/version-timestamp.ts';

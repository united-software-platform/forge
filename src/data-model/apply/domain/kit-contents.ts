// Правило полноты Данных наката для комплекта: корневой changelog
// реляционной цели и хотя бы один Index JSON поисковой. Правило знает
// раскладку вывода, но не умеет её читать — чтение живёт в Инфраструктуре.

/** Путь корневого changelog внутри каталога результата. */
export const ROOT_CHANGELOG_PATH = 'changelogs/root-changelog.xml';

/** Имя отсутствующей части Данных наката — undefined, когда раскладка полная. */
export function missingApplyDataPart(paths: readonly string[]): string | undefined {
  if (!paths.includes(ROOT_CHANGELOG_PATH)) {
    return ROOT_CHANGELOG_PATH;
  }
  const hasIndexJson = paths.some(
    (path) =>
      path.startsWith('opensearch/') &&
      path.endsWith('.json') &&
      !path.slice('opensearch/'.length).includes('/'),
  );
  if (!hasIndexJson) {
    return 'opensearch/*.json';
  }
  return undefined;
}

/** Имя отсутствующей части базового комплекта — undefined, когда комплект
 *  полный: корневой changelog обязан быть, по нему применяются changeset. */
export function missingBaseKitPart(paths: readonly string[]): string | undefined {
  if (!paths.includes(ROOT_CHANGELOG_PATH)) {
    return ROOT_CHANGELOG_PATH;
  }
  return undefined;
}

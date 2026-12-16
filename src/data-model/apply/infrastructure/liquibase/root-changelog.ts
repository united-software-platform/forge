// Корневой changelog Liquibase: includeAll по непустым каталогам видов
// объектов — то же правило у вывода и сборки комплекта, файл один и тот же.

import type { ResultFile } from '../../application/contracts.ts';

/** Каталоги видов объектов в порядке зависимостей: зависимый объект —
 *  после того, от чего зависит. */
export const OBJECT_KIND_ORDER = [
  'sequences',
  'types',
  'tables',
  'primarykeys',
  'uniqueconstraints',
  'checkconstraints',
  'indexes',
  'foreignkeys',
  'functions',
  'views',
  'storedprocedures',
  'packages',
  'triggers',
  'synonyms',
  'inserts',
] as const;

/** Корневой changelog: includeAll по непустым каталогам видов объектов. */
export function renderRootChangelog(kinds: readonly string[]): ResultFile {
  const includeAll = kinds
    .map((kind) => `    <includeAll path="objects/${kind}" relativeToChangelogFile="true"/>`)
    .join('\n');
  const content =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<databaseChangeLog\n' +
    '    xmlns="http://www.liquibase.org/xml/ns/dbchangelog"\n' +
    '    xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"\n' +
    '    xsi:schemaLocation="http://www.liquibase.org/xml/ns/dbchangelog\n' +
    '        http://www.liquibase.org/xml/ns/dbchangelog/dbchangelog-latest.xsd">\n' +
    '\n' +
    `${includeAll}\n` +
    '</databaseChangeLog>\n';
  return { path: 'changelogs/root-changelog.xml', content };
}

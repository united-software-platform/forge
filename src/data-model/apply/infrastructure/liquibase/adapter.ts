// Адаптер реляционной цели: Liquibase changelog из корневого XML и файлов
// Formatted SQL, разложенных по видам объектов, — по одному changeset в файле,
// с именем Version{отметка}_create_{вид}_{имя}.sql и секцией отката.
// Anti-Corruption Layer: форматы Liquibase не проникают дальше Инфраструктуры.
// SQL — язык PostgreSQL; идентификаторы экранирует адаптер — все имена
// в двойных кавычках, таблицы с именем схемы.

import type {
  PostgresqlTargetAdapter,
  ResultFile,
} from '../../application/contracts.ts';
import type { DomainModel } from '../../../index.ts';
import type { VersionTimestamp } from '../../domain/version-timestamp.ts';
import { postgresColumnType } from '../../domain/postgresql.ts';
import { schemaName } from '../../domain/naming.ts';

/** Каталоги видов объектов в порядке зависимостей: зависимый объект — после того, от чего зависит. */
const OBJECT_KIND_ORDER = [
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

/** Changeset до расстановки отметок: файл вида объекта и его содержимое. */
interface ChangeSetDraft {
  /** Каталог вида объекта: types, tables, primarykeys, foreignkeys. */
  readonly kind: (typeof OBJECT_KIND_ORDER)[number];
  /** Имя файла из отметки: без каталога, с расширением. */
  fileName(stamp: VersionTimestamp): string;
  /** Идентификатор changeset — из имён элементов модели. */
  readonly id: string;
  readonly sql: string;
  readonly rollback: string;
}

export class LiquibaseChangelogAdapter implements PostgresqlTargetAdapter {
  render(
    model: DomainModel,
    target: { readonly schema: string },
    baseTimestamp: VersionTimestamp,
  ): readonly ResultFile[] {
    const enumTypeNames = collectEnumTypeNames(model);
    const drafts: ChangeSetDraft[] = [];

    // Порядок применения фиксирован: типы enum, таблицы, первичные ключи,
    // внешние ключи; внутри вида — по именам элементов модели.
    for (const [fullName, typeName] of enumTypeNames) {
      const en = model.enums.find((e) => e.fullName === fullName);
      if (en === undefined) continue;
      const values = en.values.map((value) => `'${value}'`).join(', ');
      drafts.push({
        kind: 'types',
        fileName: (stamp) => `Version${stamp.digits}_create_type_${typeName}.sql`,
        id: `create-enum-${typeName}`,
        sql: `CREATE TYPE "${typeName}" AS ENUM (${values});`,
        rollback: `DROP TYPE "${typeName}";`,
      });
    }

    for (const entity of model.entities) {
      const table = schemaName(entity.name);
      const columns = entity.attributes
        .map((attribute) => {
          const columnType = postgresColumnType(attribute.type, enumTypeNames);
          return `    "${attribute.name}" ${columnType}${attribute.optional ? '' : ' NOT NULL'}`;
        })
        .join(',\n');
      drafts.push({
        kind: 'tables',
        fileName: (stamp) => `Version${stamp.digits}_create_table_${table}.sql`,
        id: `create-table-${table}`,
        sql: `CREATE TABLE "${target.schema}"."${table}" (\n${columns}\n);`,
        rollback: `DROP TABLE "${target.schema}"."${table}";`,
      });
    }

    for (const entity of model.entities) {
      const table = schemaName(entity.name);
      drafts.push({
        kind: 'primarykeys',
        fileName: (stamp) => `Version${stamp.digits}_create_primarykey_${table}.sql`,
        id: `add-primary-key-${table}`,
        sql: `ALTER TABLE "${target.schema}"."${table}" ADD CONSTRAINT "pk_${table}" PRIMARY KEY ("id");`,
        rollback: `ALTER TABLE "${target.schema}"."${table}" DROP CONSTRAINT "pk_${table}";`,
      });
    }

    for (const fk of collectForeignKeys(model)) {
      drafts.push({
        kind: 'foreignkeys',
        fileName: (stamp) => `Version${stamp.digits}_create_foreignkey_${fk.table}_${fk.column}.sql`,
        id: `add-foreign-key-${fk.table}-${fk.column}`,
        sql:
          `ALTER TABLE "${target.schema}"."${fk.table}" ADD CONSTRAINT "fk_${fk.table}_${fk.column}" ` +
          `FOREIGN KEY ("${fk.column}") REFERENCES "${target.schema}"."${fk.referencedTable}" ("id");`,
        rollback: `ALTER TABLE "${target.schema}"."${fk.table}" DROP CONSTRAINT "fk_${fk.table}_${fk.column}";`,
      });
    }

    // Отметки: минута на файл в порядке применения — вид по зависимостям,
    // внутри вида — порядок генерации (по именам элементов модели).
    const ordered = OBJECT_KIND_ORDER.flatMap((kind) => drafts.filter((draft) => draft.kind === kind));
    const files: ResultFile[] = ordered.map((draft, index) => {
      const stamp = baseTimestamp.plusMinutes(index);
      const fileName = draft.fileName(stamp);
      const logicalPath = `changelogs/objects/${draft.kind}/${fileName}`;
      return {
        path: logicalPath,
        content: [
          '-- liquibase formatted sql',
          '',
          `-- changeset forge:${draft.id} logicalFilePath:${logicalPath}`,
          draft.sql,
          `-- rollback ${draft.rollback}`,
          '',
        ].join('\n'),
      };
    });

    // Непустые каталоги видов — по одному includeAll на вид, без повторов.
    const usedKinds = OBJECT_KIND_ORDER.filter((kind) =>
      drafts.some((draft) => draft.kind === kind),
    );
    return [rootChangelog(usedKinds), ...files];
  }
}

/** Корневой changelog: includeAll по непустым каталогам видов объектов. */
function rootChangelog(kinds: readonly string[]): ResultFile {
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

/** Имя типа enum по алфавиту: полное имя -> имя типа. */
function collectEnumTypeNames(model: DomainModel): Map<string, string> {
  const used = new Set<string>();
  for (const entity of model.entities) {
    for (const attribute of entity.attributes) {
      if (attribute.type.kind === 'enum') {
        used.add(attribute.type.enumFullName);
      }
    }
  }
  const names = new Map<string, string>();
  for (const en of model.enums) {
    if (used.has(en.fullName)) {
      names.set(en.fullName, schemaName(en.name));
    }
  }
  return new Map(
    [...names.entries()].sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0)),
  );
}

/** Внешние ключи по алфавиту пар «Сущность.поле». */
function collectForeignKeys(
  model: DomainModel,
): { table: string; column: string; referencedTable: string }[] {
  const tableOfEntity = new Map(
    model.entities.map((e) => [e.name, schemaName(e.name)]),
  );
  const keys: { table: string; column: string; referencedTable: string }[] = [];
  for (const entity of model.entities) {
    // Первый атрибут — идентификатор самой Сущности, не ссылка.
    const [idAttribute, ...references] = entity.attributes;
    void idAttribute;
    for (const attribute of references) {
      if (attribute.type.kind !== 'identifier') continue;
      const referencedName = attribute.type.idMessageFullName
        .split('.')
        .pop()
        ?.replace(/Id$/, '');
      if (referencedName === undefined) continue;
      const referencedTable = tableOfEntity.get(referencedName);
      if (referencedTable === undefined) continue;
      keys.push({
        table: schemaName(entity.name),
        column: attribute.name,
        referencedTable,
      });
    }
  }
  return keys.sort((a, b) =>
    a.table !== b.table
      ? a.table < b.table
        ? -1
        : 1
      : a.column < b.column
        ? -1
        : 1,
  );
}

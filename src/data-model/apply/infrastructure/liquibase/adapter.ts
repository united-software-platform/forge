// Адаптер реляционной цели: Liquibase changelog из корневого XML и файлов
// Formatted SQL, разложенных по видам объектов, — по одному changeset в файле,
// с именем Version{отметка}_{действие}_{вид}_{имя}.sql и секцией отката.
// Дополнения изменённого черновика рендерятся отдельно: значение перечисления —
// ALTER TYPE … ADD VALUE IF NOT EXISTS на место черновика с пустым откатом,
// колонка — ALTER TABLE … ADD COLUMN без NOT NULL, создание — для новых
// объектов. Anti-Corruption Layer: форматы Liquibase не проникают дальше
// Инфраструктуры. SQL — язык PostgreSQL; идентификаторы экранирует адаптер —
// все имена в двойных кавычках, таблицы с именем схемы.

import type {
  PostgresqlTargetAdapter,
  ResultFile,
} from '../../application/contracts.ts';
import type { DomainModel } from '../../../index.ts';
import type { VersionTimestamp } from '../../domain/version-timestamp.ts';
import type { ModelAdditions } from '../../domain/model-additions.ts';
import { postgresColumnType } from '../../domain/postgresql.ts';
import { schemaName } from '../../domain/naming.ts';
import { collectUsedEnumTypeNames } from '../../domain/enum-type-names.ts';

import { OBJECT_KIND_ORDER, renderRootChangelog } from './root-changelog.ts';

type ObjectKind = (typeof OBJECT_KIND_ORDER)[number];

/** Changeset до расстановки отметок: файл вида объекта и его содержимое. */
interface ChangeSetDraft {
  /** Каталог вида объекта: types, tables, primarykeys, foreignkeys. */
  readonly kind: ObjectKind;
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
    additions?: ModelAdditions,
  ): readonly ResultFile[] {
    const drafts: ChangeSetDraft[] =
      additions === undefined
        ? this.createDrafts(model, target)
        : this.additionDrafts(model, target, additions);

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
    return [renderRootChangelog(usedKinds), ...files];
  }

  /** Новый черновик: создание всех объектов модели с нуля. */
  private createDrafts(
    model: DomainModel,
    target: { readonly schema: string },
  ): ChangeSetDraft[] {
    const enumTypeNames = collectUsedEnumTypeNames(model);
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
      drafts.push(...createTableDrafts(entity, table, target, enumTypeNames));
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

    for (const entity of model.entities) {
      const table = schemaName(entity.name);
      drafts.push(...foreignKeyDrafts(entity, table, target, model));
    }

    return drafts;
  }

  /** Дополнения изменённого черновика: значения, колонки, новые объекты. */
  private additionDrafts(
    model: DomainModel,
    target: { readonly schema: string },
    additions: ModelAdditions,
  ): ChangeSetDraft[] {
    const enumTypeNames = collectUsedEnumTypeNames(model);
    const drafts: ChangeSetDraft[] = [];

    // Новые перечисления — по алфавиту имени типа.
    const newEnums = [...additions.enums].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const en of newEnums) {
      const typeName = schemaName(en.name);
      const values = en.values.map((value) => `'${value}'`).join(', ');
      drafts.push({
        kind: 'types',
        fileName: (stamp) => `Version${stamp.digits}_create_type_${typeName}.sql`,
        id: `create-enum-${typeName}`,
        sql: `CREATE TYPE "${typeName}" AS ENUM (${values});`,
        rollback: `DROP TYPE "${typeName}";`,
      });
    }

    // Новые значения — по типам по алфавиту, внутри типа в порядке черновика:
    // последовательные AFTER-цепочки применяются в порядке файлов.
    for (const typeName of [...new Set(additions.enumValues.map((value) => value.typeName))].sort()) {
      for (const addition of additions.enumValues.filter((value) => value.typeName === typeName)) {
        const valueName = schemaName(addition.value);
        drafts.push({
          kind: 'types',
          fileName: (stamp) => `Version${stamp.digits}_update_type_${typeName}_add_value_${valueName}.sql`,
          id: `add-enum-value-${typeName}-${valueName}`,
          sql:
            `ALTER TYPE "${typeName}" ADD VALUE IF NOT EXISTS '${addition.value}' ` +
            `${addition.position.kind === 'before' ? 'BEFORE' : 'AFTER'} '${addition.position.ref}';`,
          // PostgreSQL значение перечисления не удаляет: откат пуст, повторный
          // накат проходит оператором IF NOT EXISTS.
          rollback: 'empty',
        });
      }
    }

    // Новые Сущности — таблицы и их первичные ключи.
    for (const entity of additions.entities) {
      const table = schemaName(entity.name);
      drafts.push(...createTableDrafts(entity, table, target, enumTypeNames));
    }

    // Новые колонки существующих таблиц — без NOT NULL.
    const attributeAdditions = [...additions.attributes].sort((a, b) =>
      a.entityName !== b.entityName
        ? a.entityName < b.entityName
          ? -1
          : 1
        : a.attribute.name < b.attribute.name
          ? -1
          : 1,
    );
    for (const addition of attributeAdditions) {
      const table = schemaName(addition.entityName);
      const columnType = postgresColumnType(addition.attribute.type, enumTypeNames);
      drafts.push({
        kind: 'tables',
        fileName: (stamp) => `Version${stamp.digits}_update_table_${table}_add_${addition.attribute.name}.sql`,
        id: `add-column-${table}-${addition.attribute.name}`,
        sql: `ALTER TABLE "${target.schema}"."${table}" ADD COLUMN "${addition.attribute.name}" ${columnType};`,
        rollback: `ALTER TABLE "${target.schema}"."${table}" DROP COLUMN "${addition.attribute.name}";`,
      });
    }

    // Первичные ключи новых Сущностей.
    for (const entity of additions.entities) {
      const table = schemaName(entity.name);
      drafts.push({
        kind: 'primarykeys',
        fileName: (stamp) => `Version${stamp.digits}_create_primarykey_${table}.sql`,
        id: `add-primary-key-${table}`,
        sql: `ALTER TABLE "${target.schema}"."${table}" ADD CONSTRAINT "pk_${table}" PRIMARY KEY ("id");`,
        rollback: `ALTER TABLE "${target.schema}"."${table}" DROP CONSTRAINT "pk_${table}";`,
      });
    }

    // Внешние ключи новых Сущностей и новых ссылочных колонок.
    for (const entity of additions.entities) {
      const table = schemaName(entity.name);
      drafts.push(...foreignKeyDrafts(entity, table, target, model));
    }
    for (const addition of attributeAdditions) {
      if (addition.attribute.type.kind !== 'identifier') continue;
      const table = schemaName(addition.entityName);
      const column = addition.attribute.name;
      const referencedName = addition.attribute.type.idMessageFullName
        .split('.')
        .pop()
        ?.replace(/Id$/, '');
      if (referencedName === undefined) continue;
      const referencedTable = tableOfModel(model, referencedName);
      if (referencedTable === undefined) continue;
      drafts.push({
        kind: 'foreignkeys',
        fileName: (stamp) => `Version${stamp.digits}_create_foreignkey_${table}_${column}.sql`,
        id: `add-foreign-key-${table}-${column}`,
        sql:
          `ALTER TABLE "${target.schema}"."${table}" ADD CONSTRAINT "fk_${table}_${column}" ` +
          `FOREIGN KEY ("${column}") REFERENCES "${target.schema}"."${referencedTable}" ("id");`,
        rollback: `ALTER TABLE "${target.schema}"."${table}" DROP CONSTRAINT "fk_${table}_${column}";`,
      });
    }

    return drafts;
  }
}

/** Changeset создания таблицы Сущности. */
function createTableDrafts(
  entity: { readonly name: string; readonly attributes: readonly { readonly name: string; readonly type: import('../../../index.ts').AttributeType; readonly optional: boolean }[] },
  table: string,
  target: { readonly schema: string },
  enumTypeNames: ReadonlyMap<string, string>,
): ChangeSetDraft[] {
  const columns = entity.attributes
    .map((attribute) => {
      const columnType = postgresColumnType(attribute.type, enumTypeNames);
      return `    "${attribute.name}" ${columnType}${attribute.optional ? '' : ' NOT NULL'}`;
    })
    .join(',\n');
  return [
    {
      kind: 'tables',
      fileName: (stamp) => `Version${stamp.digits}_create_table_${table}.sql`,
      id: `create-table-${table}`,
      sql: `CREATE TABLE "${target.schema}"."${table}" (\n${columns}\n);`,
      rollback: `DROP TABLE "${target.schema}"."${table}";`,
    },
  ];
}

/** Changeset внешних ключей ссылочных Атрибутов Сущности — по алфавиту колонок. */
function foreignKeyDrafts(
  entity: { readonly name: string; readonly attributes: readonly { readonly name: string; readonly type: import('../../../index.ts').AttributeType }[] },
  table: string,
  target: { readonly schema: string },
  model: DomainModel,
): ChangeSetDraft[] {
  const drafts: ChangeSetDraft[] = [];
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
    const referencedTable = tableOfModel(model, referencedName);
    if (referencedTable === undefined) continue;
    drafts.push({
      kind: 'foreignkeys',
      fileName: (stamp) => `Version${stamp.digits}_create_foreignkey_${table}_${attribute.name}.sql`,
      id: `add-foreign-key-${table}-${attribute.name}`,
      sql:
        `ALTER TABLE "${target.schema}"."${table}" ADD CONSTRAINT "fk_${table}_${attribute.name}" ` +
        `FOREIGN KEY ("${attribute.name}") REFERENCES "${target.schema}"."${referencedTable}" ("id");`,
      rollback: `ALTER TABLE "${target.schema}"."${table}" DROP CONSTRAINT "fk_${table}_${attribute.name}";`,
    });
  }
  return drafts;
}

/** Таблица Сущности по имени Сущности. */
function tableOfModel(model: DomainModel, entityName: string): string | undefined {
  const entity = model.entities.find((item) => item.name === entityName);
  return entity === undefined ? undefined : schemaName(entity.name);
}

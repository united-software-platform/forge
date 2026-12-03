// Адаптер реляционной цели: Liquibase changelog в YAML (D6).
// Anti-Corruption Layer: форматы Liquibase не проникают дальше Инфраструктуры.
// Все строки-скаляры — в двойных кавычках: Liquibase читает YAML по правилам 1.1.

import { Document, Scalar, visit } from 'yaml';
import type {
  PostgresqlTargetAdapter,
  ResultFile,
} from '../../application/contracts.ts';
import type { AttributeType, DomainModel } from '../../domain/model.ts';
import { toSnakeCase } from '../../domain/naming.ts';

/** Отображение типа словаря в тип колонки PostgreSQL. */
export function postgresColumnType(type: AttributeType, enumTypeNames: ReadonlyMap<string, string>): string {
  switch (type.kind) {
    case 'identifier':
      return 'uuid';
    case 'enum':
      return enumTypeNames.get(type.enumFullName) ?? toSnakeCase(type.enumFullName.split('.').pop() ?? '');
    case 'scalar':
      return POSTGRES_SCALARS[type.scalar];
    case 'timestamp':
      return 'timestamptz';
    case 'date':
      return 'date';
  }
}

const POSTGRES_SCALARS: Readonly<Record<string, string>> = {
  string: 'text',
  int32: 'integer',
  int64: 'bigint',
  float: 'real',
  double: 'double precision',
  bool: 'boolean',
  bytes: 'bytea',
};

interface ColumnSpec {
  name: string;
  type: string;
  nullable: boolean;
  primaryKey: boolean;
}

export class LiquibaseChangelogAdapter implements PostgresqlTargetAdapter {
  render(
    model: DomainModel,
    target: { readonly schema: string },
  ): readonly ResultFile[] {
    const enumTypeNames = collectEnumTypeNames(model);

    // Порядок changeset фиксирован: типы enum, таблицы, внешние ключи.
    const changeSets: unknown[] = [];

    for (const [fullName, typeName] of enumTypeNames) {
      const en = model.enums.find((e) => e.fullName === fullName);
      if (en === undefined) continue;
      const values = en.values.map((value) => `'${value}'`).join(', ');
      changeSets.push(
        changeSet(`create-enum-${typeName}`, [
          { sql: { dbms: 'postgresql', sql: `CREATE TYPE ${typeName} AS ENUM (${values});` } },
        ]),
      );
    }

    for (const entity of model.entities) {
      const tableName = toSnakeCase(entity.name);
      const columns: unknown[] = [];
      for (const attribute of entity.attributes) {
        columns.push({
          column: {
            name: attribute.name,
            type: postgresColumnType(attribute.type, enumTypeNames),
            constraints: {
              ...(attribute.name === 'id' ? { primaryKey: true } : {}),
              nullable: attribute.optional,
            },
          },
        });
      }
      changeSets.push(
        changeSet(`create-table-${tableName}`, [
          {
            createTable: {
              tableName,
              schemaName: target.schema,
              columns,
            },
          },
        ]),
      );
    }

    const foreignKeys = collectForeignKeys(model);
    for (const fk of foreignKeys) {
      changeSets.push(
        changeSet(`add-foreign-key-${fk.table}-${fk.column}`, [
          {
            addForeignKeyConstraint: {
              baseTableSchemaName: target.schema,
              baseTableName: fk.table,
              baseColumnNames: fk.column,
              constraintName: `fk_${fk.table}_${fk.column}`,
              referencedTableSchemaName: target.schema,
              referencedTableName: fk.referencedTable,
              referencedColumnNames: 'id',
            },
          },
        ]),
      );
    }

    const changelog = stringifyQuoted({ databaseChangeLog: changeSets });
    return [{ path: 'postgresql/changelog.yaml', content: changelog }];
  }
}

function changeSet(id: string, changes: unknown[]): unknown {
  return { changeSet: { id, author: 'forge', changes } };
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
      names.set(en.fullName, toSnakeCase(en.name));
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
    model.entities.map((e) => [e.name, toSnakeCase(e.name)]),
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
        table: toSnakeCase(entity.name),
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

/** YAML со всеми строковыми скалярами в двойных кавычках, без переноса строк. */
export function stringifyQuoted(value: unknown): string {
  const doc = new Document(value);
  visit(doc, {
    Scalar: (_key, scalar) => {
      if (typeof scalar.value === 'string') {
        scalar.type = Scalar.QUOTE_DOUBLE;
      }
    },
  });
  return `${doc.toString({ indent: 2, indentSeq: false, lineWidth: 0 })}`;
}

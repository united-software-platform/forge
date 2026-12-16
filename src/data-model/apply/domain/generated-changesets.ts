// Чтение changeset базового комплекта как перечня уже сгенерированного:
// типы со значениями из CREATE TYPE и их дополнений, таблицы с колонками
// и их обязательностью из CREATE TABLE и дополнений, первичные и внешние
// ключи — из ограничений. Формат changeset тот, что выводит сам forge:
// файл, который не удалось разобрать как сгенерированный, — нарушение
// с именем файла, молча считать его отсутствующим нельзя. Чтение файлов
// живёт в Инфраструктуре; здесь — только разбор содержимого.

import type { Violation } from '../../index.ts';

/** Changeset файл базового комплекта: путь относительно комплекта и содержимое. */
export interface ChangesetFile {
  readonly path: string;
  readonly content: string;
}

/** Сгенерированное перечисление: имя типа и значения — proto-имена по порядку. */
export interface GeneratedEnum {
  readonly typeName: string;
  readonly values: string[];
}

/** Сгенерированная колонка: имя, тип PostgreSQL и обязательность. */
export interface GeneratedColumn {
  readonly name: string;
  readonly type: string;
  readonly optional: boolean;
}

/** Сгенерированная таблица: колонки и наличие первичного ключа. */
export interface GeneratedTable {
  readonly name: string;
  readonly columns: readonly GeneratedColumn[];
  readonly primaryKey: boolean;
}

/** Перечень уже сгенерированного: типы и таблицы по именам схемы БД;
 *  позднейшая отметка времени файлов — стартовая точка отметок дополнений. */
export interface GeneratedContent {
  readonly enums: ReadonlyMap<string, GeneratedEnum>;
  readonly tables: ReadonlyMap<string, GeneratedTable>;
  readonly latestStamp: string | undefined;
}

/** Результат чтения: содержание и нарушения о неразобранных файлах. */
export interface GeneratedReading {
  readonly content: GeneratedContent;
  readonly violations: readonly Violation[];
}

const STAMP_PATTERN = /Version(\d{14})_/;

/** Порядок видов объектов — тот же, что у корневого changelogа: зависимый
 *  вид обрабатывается после того, от чего зависит. */
const KIND_ORDER = [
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
];

/** Порядок применения changeset: отметка имени файла, затем вид объекта —
 *  ограничения обрабатываются после своих таблиц. */
function changesetOrder(path: string): readonly [string, number, string] {
  const stamp = STAMP_PATTERN.exec(path)?.[1] ?? '';
  const kind = path.split('/')[2] ?? '';
  const kindIndex = KIND_ORDER.indexOf(kind);
  return [stamp, kindIndex === -1 ? KIND_ORDER.length : kindIndex, path];
}

/** Читает changeset базового комплекта: каждый файл — одно сгенерированное
 *  forge изменение; применение идёт по отметкам имён файлов. */
export function readGeneratedChangesets(files: readonly ChangesetFile[]): GeneratedReading {
  const enums = new Map<string, GeneratedEnum>();
  const tables = new Map<string, GeneratedTable>();
  const violations: Violation[] = [];
  let latestStamp: string | undefined = undefined;

  const ordered = [...files].sort((a, b) => {
    const [stampA, kindA, pathA] = changesetOrder(a.path);
    const [stampB, kindB, pathB] = changesetOrder(b.path);
    return stampA !== stampB
      ? stampA < stampB
        ? -1
        : 1
      : kindA !== kindB
        ? kindA - kindB
        : pathA < pathB
          ? -1
          : 1;
  });
  for (const file of ordered) {
    const stamp = STAMP_PATTERN.exec(file.path)?.[1];
    if (stamp !== undefined && (latestStamp === undefined || stamp > latestStamp)) {
      latestStamp = stamp;
    }
    const statement = sqlStatement(file);
    const parsed = parseStatement(statement.sql);
    if (parsed === undefined) {
      violations.push({
        file: file.path,
        line: 1,
        message: 'changeset базового комплекта не разобран как сгенерированный forge — вывод остановлен',
      });
      continue;
    }
    switch (parsed.kind) {
      case 'enum':
        enums.set(parsed.typeName, { typeName: parsed.typeName, values: [...parsed.values] });
        break;
      case 'enum-value': {
        const en = enums.get(parsed.typeName);
        if (en === undefined) {
          violations.push({
            file: file.path,
            line: 1,
            message: `значение перечисления дополняет неизвестный тип ${parsed.typeName}`,
          });
          break;
        }
        insertEnumValue(en.values, parsed.value, parsed.position);
        break;
      }
      case 'table':
        tables.set(parsed.tableName, {
          name: parsed.tableName,
          columns: parsed.columns.map((column) => ({ ...column })),
          primaryKey: false,
        });
        break;
      case 'column': {
        const table = tables.get(parsed.tableName);
        if (table === undefined) {
          violations.push({
            file: file.path,
            line: 1,
            message: `колонка дополняет неизвестную таблицу ${parsed.tableName}`,
          });
          break;
        }
        (table.columns as GeneratedColumn[]).push({ name: parsed.column.name, type: parsed.column.type, optional: true });
        break;
      }
      case 'primarykey': {
        const table = tables.get(parsed.tableName);
        if (table !== undefined) {
          (table as { primaryKey: boolean }).primaryKey = true;
        }
        break;
      }
      case 'foreignkey':
        break; // внешний ключ не создаёт объектов для сравнения: ссылка — колонка
    }
  }

  return {
    content: { enums, tables, latestStamp },
    violations,
  };
}

/** SQL-оператор changeset: строки между заголовком и секцией отката. */
function sqlStatement(file: ChangesetFile): { sql: string } {
  const lines = file.content.split('\n');
  const start = lines.findIndex((line) => line.startsWith('-- changeset '));
  const end = lines.findIndex((line) => line.startsWith('-- rollback'));
  const body = lines.slice(start + 1, end === -1 ? lines.length : end);
  return { sql: body.join('\n').trim() };
}

type ParsedStatement =
  | { readonly kind: 'enum'; readonly typeName: string; readonly values: readonly string[] }
  | {
      readonly kind: 'enum-value';
      readonly typeName: string;
      readonly value: string;
      readonly position: { readonly kind: 'before' | 'after'; readonly ref: string } | undefined;
    }
  | { readonly kind: 'table'; readonly tableName: string; readonly columns: readonly GeneratedColumn[] }
  | { readonly kind: 'column'; readonly tableName: string; readonly column: GeneratedColumn }
  | { readonly kind: 'primarykey'; readonly tableName: string }
  | { readonly kind: 'foreignkey'; readonly tableName: string };

const ENUM_STATEMENT = /^CREATE TYPE "([a-z0-9_]+)" AS ENUM \(([^)]*)\);$/;
const ENUM_VALUE_STATEMENT =
  /^ALTER TYPE "([a-z0-9_]+)" ADD VALUE IF NOT EXISTS '([A-Z0-9_]+)'(?: (BEFORE|AFTER) '([A-Z0-9_]+)')?;$/;
const TABLE_STATEMENT = /^CREATE TABLE "[a-z0-9_]+"."([a-z0-9_]+)" \($/;
const COLUMN_LINE = /^    "([a-z0-9_]+)" ([A-Za-z0-9_ ]+?)( NOT NULL)?,?$/;
const COLUMN_STATEMENT = /^ALTER TABLE "[a-z0-9_]+"."([a-z0-9_]+)" ADD COLUMN "([a-z0-9_]+)" ([A-Za-z0-9_ ]+?);$/;
const PRIMARYKEY_STATEMENT =
  /^ALTER TABLE "[a-z0-9_]+"."([a-z0-9_]+)" ADD CONSTRAINT "pk_[a-z0-9_]+" PRIMARY KEY \("id"\);$/;
const FOREIGNKEY_STATEMENT =
  /^ALTER TABLE "[a-z0-9_]+"."([a-z0-9_]+)" ADD CONSTRAINT "fk_[a-z0-9_]+" FOREIGN KEY \("[a-z0-9_]+"\) REFERENCES "[a-z0-9_]+"."([a-z0-9_]+)" \("id"\);$/;

/** Разбирает оператор по формату вывода forge; вне формата — undefined. */
function parseStatement(sql: string): ParsedStatement | undefined {
  const enumMatch = ENUM_STATEMENT.exec(sql);
  if (enumMatch !== null) {
    const values = enumMatch[2]
      .split(',')
      .map((part) => part.trim().replace(/^'|'$/g, ''))
      .filter((value) => value !== '');
    return { kind: 'enum', typeName: enumMatch[1], values };
  }

  const valueMatch = ENUM_VALUE_STATEMENT.exec(sql);
  if (valueMatch !== null) {
    return {
      kind: 'enum-value',
      typeName: valueMatch[1],
      value: valueMatch[2],
      position:
        valueMatch[3] === undefined || valueMatch[4] === undefined
          ? undefined
          : { kind: valueMatch[3].toLowerCase() as 'before' | 'after', ref: valueMatch[4] },
    };
  }

  const columnMatch = COLUMN_STATEMENT.exec(sql);
  if (columnMatch !== null) {
    return {
      kind: 'column',
      tableName: columnMatch[1],
      column: { name: columnMatch[2], type: columnMatch[3], optional: true },
    };
  }

  const primaryKeyMatch = PRIMARYKEY_STATEMENT.exec(sql);
  if (primaryKeyMatch !== null) {
    return { kind: 'primarykey', tableName: primaryKeyMatch[1] };
  }

  const foreignKeyMatch = FOREIGNKEY_STATEMENT.exec(sql);
  if (foreignKeyMatch !== null) {
    return { kind: 'foreignkey', tableName: foreignKeyMatch[1] };
  }

  // CREATE TABLE — многострочный: заголовок, строки колонок, «);».
  const lines = sql.split('\n');
  const tableMatch = TABLE_STATEMENT.exec(lines[0] ?? '');
  if (tableMatch !== null && lines[lines.length - 1] === ');') {
    const columns: GeneratedColumn[] = [];
    for (const line of lines.slice(1, -1)) {
      const columnMatch = COLUMN_LINE.exec(line);
      if (columnMatch === null) {
        return undefined;
      }
      columns.push({ name: columnMatch[1], type: columnMatch[2].trim(), optional: columnMatch[3] === undefined });
    }
    return { kind: 'table', tableName: tableMatch[1], columns };
  }

  return undefined;
}

/** Вставляет значение перечисления на место из оператора дополнения. */
function insertEnumValue(
  values: string[],
  value: string,
  position: { readonly kind: 'before' | 'after'; readonly ref: string } | undefined,
): void {
  if (position === undefined) {
    values.push(value);
    return;
  }
  const refIndex = values.indexOf(position.ref);
  if (refIndex === -1) {
    values.push(value);
    return;
  }
  values.splice(position.kind === 'before' ? refIndex : refIndex + 1, 0, value);
}

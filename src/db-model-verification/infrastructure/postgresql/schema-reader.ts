// Читатель цели postgresql: четыре запроса к pg_catalog в транзакции только
// для чтения — запись в базу невозможна на уровне самой базы (D3).
// Anti-Corruption Layer: строки каталога не проникают в Домен [DDD-025..026].

import type {
  PostgresqlConnection,
  TargetConnection,
  TargetSchemaReader,
} from '../../application/contracts.ts';
import type {
  IdentifierValue,
  ImageAttribute,
  ImageEntity,
  ReferenceValue,
  TargetImage,
} from '../../domain/image.ts';

/** Минимальный интерфейс клиента pg, необходимый читателю; вводится параметром. */
export interface PostgresClient {
  query(sql: string, params?: readonly unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
  connect(): Promise<void>;
  end(): Promise<void>;
}

export type PostgresClientFactory = (config: {
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly password: string;
  readonly database: string;
}) => PostgresClient;

const SERVICE_TABLES = new Set(['databasechangelog', 'databasechangeloglock']);

/** Написания каталога приводятся к написанию словаря; неизвестное — как есть. */
const CATALOG_TYPES: Readonly<Record<string, string>> = {
  int4: 'integer',
  int8: 'bigint',
  float4: 'real',
  float8: 'double precision',
  bool: 'boolean',
};

const COLUMNS_SQL = `
SELECT c.relname AS table_name, a.attname AS column_name, ty.typname AS type_name, a.attnotnull AS not_null
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
JOIN pg_type ty ON ty.oid = a.atttypid
WHERE c.relkind = 'r' AND n.nspname = $1
ORDER BY c.relname, a.attname`;

const PRIMARY_KEYS_SQL = `
SELECT tc.relname AS table_name, a.attname AS column_name, k.ord AS position, cardinality(i.indkey::smallint[]) AS column_count
FROM pg_index i
JOIN pg_class tc ON tc.oid = i.indrelid
JOIN pg_namespace n ON n.oid = tc.relnamespace AND n.nspname = $1
CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
JOIN pg_attribute a ON a.attrelid = tc.oid AND a.attnum = k.attnum
WHERE i.indisprimary
ORDER BY tc.relname, k.ord`;

const FOREIGN_KEYS_SQL = `
SELECT src.relname AS table_name, sa.attname AS column_name,
       tgt.relname AS referenced_table, ta.attname AS referenced_column,
       cardinality(con.conkey::smallint[]) AS column_count
FROM pg_constraint con
JOIN pg_class src ON src.oid = con.conrelid
JOIN pg_namespace n ON n.oid = src.relnamespace AND n.nspname = $1
CROSS JOIN LATERAL unnest(con.conkey) WITH ORDINALITY AS ck(attnum, ord)
JOIN pg_attribute sa ON sa.attrelid = src.oid AND sa.attnum = ck.attnum
JOIN LATERAL unnest(con.confkey) WITH ORDINALITY AS ck2(attnum, ord) ON ck2.ord = ck.ord
JOIN pg_class tgt ON tgt.oid = con.confrelid
JOIN pg_attribute ta ON ta.attrelid = tgt.oid AND ta.attnum = ck2.attnum
WHERE con.contype = 'f'
ORDER BY src.relname, sa.attname, ck.ord`;

const ENUM_TYPES_SQL = `
SELECT t.typname AS type_name, e.enumlabel AS value
FROM pg_type t
JOIN pg_namespace n ON n.oid = t.typnamespace AND n.nspname = $1
JOIN pg_enum e ON e.enumtypid = t.oid
ORDER BY t.typname, e.enumsortorder`;

export class PostgresqlSchemaReader implements TargetSchemaReader {
  private readonly connect: PostgresClientFactory;

  constructor(connect: PostgresClientFactory) {
    this.connect = connect;
  }

  async read(connection: TargetConnection): Promise<TargetImage> {
    if (connection.kind !== 'postgresql') {
      throw new Error('читатель postgresql получил цель не postgresql');
    }
    const client = await this.openClient(connection);
    try {
      await client.query('BEGIN');
      await client.query('SET TRANSACTION READ ONLY');
      const columns = await client.query(COLUMNS_SQL, [connection.schema]);
      const primaryKeys = await client.query(PRIMARY_KEYS_SQL, [connection.schema]);
      const foreignKeys = await client.query(FOREIGN_KEYS_SQL, [connection.schema]);
      const enumTypes = await client.query(ENUM_TYPES_SQL, [connection.schema]);
      await client.query('COMMIT');
      return buildImage(columns.rows, primaryKeys.rows, foreignKeys.rows, enumTypes.rows);
    } finally {
      await client.end();
    }
  }

  private async openClient(connection: PostgresqlConnection): Promise<PostgresClient> {
    const client = this.connect({
      host: connection.host,
      port: connection.port,
      user: connection.user,
      password: connection.password,
      database: connection.database,
    });
    await client.connect();
    return client;
  }
}

interface PrimaryKey {
  readonly columns: readonly string[];
  readonly singleColumn: boolean;
}

function buildImage(
  columnRows: readonly Record<string, unknown>[],
  primaryKeyRows: readonly Record<string, unknown>[],
  foreignKeysRows: readonly Record<string, unknown>[],
  enumTypeRows: readonly Record<string, unknown>[],
): TargetImage {
  const primaryKeys = new Map<string, PrimaryKey>();
  for (const row of primaryKeyRows) {
    const table = String(row.table_name);
    if (SERVICE_TABLES.has(table)) continue;
    const existing = primaryKeys.get(table);
    const column = String(row.column_name);
    const singleColumn = Number(row.column_count) === 1;
    const columns = existing === undefined ? [column] : [...existing.columns, column];
    primaryKeys.set(table, { columns, singleColumn });
  }

  // Внешние ключи на колонке: одиночные на id таблицы цели дают ссылку,
  // прочие (составные, не на id, несколько сразу) — «не на колонку id».
  const singleReferences = new Map<string, string>();
  const otherReferences = new Set<string>();
  for (const row of foreignKeysRows) {
    const columnKey = `${String(row.table_name)}.${String(row.column_name)}`;
    if (Number(row.column_count) === 1 && String(row.referenced_column) === 'id') {
      singleReferences.set(columnKey, String(row.referenced_table));
    } else {
      otherReferences.add(columnKey);
    }
  }

  const byTable = new Map<string, Record<string, unknown>[]>();
  for (const row of columnRows) {
    const table = String(row.table_name);
    if (SERVICE_TABLES.has(table)) continue;
    const rows = byTable.get(table) ?? [];
    rows.push(row);
    byTable.set(table, rows);
  }

  const entities: ImageEntity[] = [...byTable.entries()].map(([table, rows]) => ({
    name: table,
    attributes: rows
      .map((row): ImageAttribute => {
        const typeKey = normalizeType(String(row.type_name));
        const notNull = row.not_null === true;
        const columnKey = `${table}.${String(row.column_name)}`;
        return {
          name: String(row.column_name),
          type: { key: typeKey, label: typeKey },
          nullable: { value: !notNull, label: notNull ? 'NOT NULL' : 'допускает NULL' },
          identifier: identifierOf(primaryKeys.get(table), String(row.column_name)),
          reference: referenceOf(columnKey, singleReferences, otherReferences),
        };
      })
      .sort(byName),
  }));

  const enumTypes = new Map<string, string[]>();
  for (const row of enumTypeRows) {
    const name = String(row.type_name);
    const values = enumTypes.get(name) ?? [];
    values.push(String(row.value));
    enumTypes.set(name, values);
  }

  return {
    entities: entities.sort(byName),
    enumTypes: [...enumTypes.entries()]
      .map(([name, values]) => ({ name, values }))
      .sort(byName),
  };
}

function identifierOf(primaryKey: PrimaryKey | undefined, column: string): IdentifierValue {
  if (primaryKey === undefined) {
    return { kind: 'absent' };
  }
  if (primaryKey.singleColumn) {
    return primaryKey.columns[0] === column
      ? { kind: 'identifier' }
      : { kind: 'other' };
  }
  return primaryKey.columns.includes(column)
    ? { kind: 'composite', columns: primaryKey.columns }
    : { kind: 'other' };
}

function referenceOf(
  columnKey: string,
  singleReferences: ReadonlyMap<string, string>,
  otherReferences: ReadonlySet<string>,
): ReferenceValue {
  const target = singleReferences.get(columnKey);
  if (target !== undefined) {
    return { kind: 'reference', target };
  }
  if (otherReferences.has(columnKey)) {
    return { kind: 'other' };
  }
  return { kind: 'none' };
}

function normalizeType(typname: string): string {
  return CATALOG_TYPES[typname] ?? typname;
}

function byName(a: { readonly name: string }, b: { readonly name: string }): number {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

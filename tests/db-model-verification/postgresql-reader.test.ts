// Задача 4.3: читатель postgresql на фикстурах — образ учебной модели,
// служебные таблицы Liquibase отсеяны, int4/int8 приводятся к словарю,
// неизвестный тип остаётся ключом, чтение идёт в транзакции только для чтения.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PostgresqlSchemaReader } from '../../src/db-model-verification/infrastructure/postgresql/schema-reader.ts';
import type { PostgresClient } from '../../src/db-model-verification/infrastructure/postgresql/schema-reader.ts';
import { verify } from '../../src/db-model-verification/domain/verify.ts';
import { ModelDraftImageBuilder } from '../../src/db-model-verification/infrastructure/draft-image-builder.ts';
import { BufModelReader } from '../../src/data-model/infrastructure/buf-model-reader.ts';
import { buildModel } from '../../src/data-model/domain/rules.ts';
import type { TargetImage } from '../../src/db-model-verification/domain/image.ts';

const fixturesDir = join(import.meta.dirname, 'fixtures/postgresql');

async function fixtureRows(name: string): Promise<Record<string, unknown>[]> {
  return JSON.parse(await readFile(join(fixturesDir, name), 'utf8'));
}

interface RecordingClient extends PostgresClient {
  readonly queries: readonly string[];
}

/** Клиент на фикстурах: разбор ответов каталога по признакам запроса. */
async function fixtureClient(
  overrides: Partial<Record<string, Record<string, unknown>[]>> = {},
): Promise<RecordingClient> {
  const queries: string[] = [];
  const rows = {
    columns: overrides.columns ?? (await fixtureRows('columns.json')),
    'primary-keys': overrides['primary-keys'] ?? (await fixtureRows('primary-keys.json')),
    'foreign-keys': overrides['foreign-keys'] ?? (await fixtureRows('foreign-keys.json')),
    'enum-types': overrides['enum-types'] ?? (await fixtureRows('enum-types.json')),
  };
  return {
    queries,
    async connect() {},
    async end() {},
    async query(sql: string) {
      queries.push(sql);
      if (sql.trim() === 'BEGIN' || sql.includes('READ ONLY') || sql.trim() === 'COMMIT') {
        return { rows: [] };
      }
      if (sql.includes('pg_enum')) return { rows: rows['enum-types'] };
      if (sql.includes('pg_index')) return { rows: rows['primary-keys'] };
      if (sql.includes('pg_constraint')) return { rows: rows['foreign-keys'] };
      return { rows: rows.columns };
    },
  };
}

const CONNECTION = {
  kind: 'postgresql',
  host: '127.0.0.1',
  port: 5432,
  user: 'postgres',
  password: 'secret',
  database: 'check',
  schema: 'public',
} as const;

async function readImage(client: PostgresClient): Promise<TargetImage> {
  return new PostgresqlSchemaReader(() => client).read(CONNECTION);
}

test('образ учебной модели: таблицы, типы, ключи, перечисление', async () => {
  const image = await readImage(await fixtureClient());

  assert.deepEqual(image.entities.map((e) => e.name), ['customer', 'order']);

  const customer = image.entities[0];
  assert.deepEqual(customer.attributes.map((a) => a.name), ['birth_date', 'id', 'name', 'note']);
  const id = customer.attributes.find((a) => a.name === 'id');
  assert.deepEqual(id?.type, { key: 'uuid', label: 'uuid' });
  assert.deepEqual(id?.identifier, { kind: 'identifier' });
  assert.deepEqual(id?.nullable, { value: false, label: 'NOT NULL' });
  const note = customer.attributes.find((a) => a.name === 'note');
  assert.deepEqual(note?.nullable, { value: true, label: 'допускает NULL' });

  const order = image.entities[1];
  const customerId = order.attributes.find((a) => a.name === 'customer_id');
  assert.deepEqual(customerId?.reference, { kind: 'reference', target: 'customer' });
  const status = order.attributes.find((a) => a.name === 'status');
  assert.deepEqual(status?.type, { key: 'order_status', label: 'order_status' });

  assert.deepEqual(image.enumTypes, [
    { name: 'order_status', values: ['ORDER_STATUS_NEW', 'ORDER_STATUS_PAID'] },
  ]);
});

test('databasechangelog и databasechangeloglock отсеяны', async () => {
  const image = await readImage(await fixtureClient());
  const names = image.entities.map((e) => e.name);
  assert.equal(names.includes('databasechangelog'), false);
  assert.equal(names.includes('databasechangeloglock'), false);
});

test('int4 даёт integer, int8 — bigint, неизвестный тип остаётся ключом', async () => {
  const columns = (await fixtureRows('columns.json')).filter(
    (row) => row.table_name === 'customer',
  );
  columns.push(
    { table_name: 'customer', column_name: 'count', type_name: 'int4', not_null: true },
    { table_name: 'customer', column_name: 'total', type_name: 'int8', not_null: true },
    { table_name: 'customer', column_name: 'extra', type_name: 'jsonb', not_null: true },
  );
  const image = await readImage(await fixtureClient({ columns }));

  const customer = image.entities.find((e) => e.name === 'customer');
  assert.equal(customer?.attributes.find((a) => a.name === 'count')?.type.key, 'integer');
  assert.equal(customer?.attributes.find((a) => a.name === 'total')?.type.key, 'bigint');
  assert.equal(customer?.attributes.find((a) => a.name === 'extra')?.type.key, 'jsonb');
});

test('чтение идёт в транзакции только для чтения', async () => {
  const client = await fixtureClient();
  await readImage(client);
  assert.equal(client.queries[0], 'BEGIN');
  assert.equal(client.queries[1], 'SET TRANSACTION READ ONLY');
  assert.equal(client.queries.at(-1), 'COMMIT');
  assert.equal(
    client.queries.length,
    7,
    'четыре запроса каталога между BEGIN/READ ONLY и COMMIT',
  );
});

test('прочитанный образ равен ожидаемому образу черновика', async () => {
  const read = await new BufModelReader(join(import.meta.dirname, '../apply-data-output/project')).read();
  assert.equal(read.kind, 'module');
  if (read.kind !== 'module') return;
  const { model, violations } = buildModel(read.source);
  assert.deepEqual(violations, []);

  const expected = new ModelDraftImageBuilder().build(model, 'postgresql');
  const actual = await readImage(await fixtureClient());
  assert.deepEqual(verify(expected, actual), []);
});

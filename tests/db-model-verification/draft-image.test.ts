// Задача 4.1: ожидаемый образ учебной модели для обеих целей; ключи типов
// даёт та же функция словаря, что работает в адаптерах вывода.

import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { BufModelReader } from '../../src/data-model/infrastructure/buf-model-reader.ts';
import { buildModel } from '../../src/data-model/domain/rules.ts';
import type { DomainModel } from '../../src/data-model/domain/model.ts';
import type { AttributeType } from '../../src/data-model/domain/model.ts';
import { ModelDraftImageBuilder } from '../../src/db-model-verification/infrastructure/draft-image-builder.ts';
import { postgresColumnType } from '../../src/target-dictionary/postgresql.ts';
import { opensearchPropertyType } from '../../src/target-dictionary/opensearch.ts';
import { opensearchPropertySignature } from '../../src/db-model-verification/infrastructure/opensearch/property-signature.ts';

const projectDir = join(import.meta.dirname, '../apply-data-output/project');

async function trainingModel(): Promise<DomainModel> {
  const read = await new BufModelReader(projectDir).read();
  assert.equal(read.kind, 'module');
  if (read.kind !== 'module') throw new Error('unreachable');
  const { model, violations } = buildModel(read.source);
  assert.deepEqual(violations, []);
  return model;
}

test('ожидаемый образ учебной модели для postgresql', async () => {
  const image = new ModelDraftImageBuilder().build(await trainingModel(), 'postgresql');

  assert.deepEqual(image.entities.map((e) => e.name), ['customer', 'order']);

  const customer = image.entities[0];
  assert.deepEqual(customer.attributes.map((a) => a.name), ['birth_date', 'id', 'name', 'note']);
  assert.deepEqual(customer.attributes.map((a) => a.type.key), ['date', 'uuid', 'text', 'text']);
  assert.deepEqual(customer.attributes.map((a) => a.type.label), ['Date', 'uuid', 'string', 'string']);
  assert.deepEqual(
    customer.attributes.map((a) => a.nullable?.label),
    ['обязательный', 'обязательный', 'обязательный', 'допускает NULL'],
  );
  assert.deepEqual(customer.attributes.map((a) => a.identifier?.kind), ['none', 'identifier', 'none', 'none']);
  assert.deepEqual(customer.attributes.map((a) => a.reference), [undefined, undefined, undefined, undefined]);

  const order = image.entities[1];
  assert.deepEqual(order.attributes.map((a) => a.name), ['created_at', 'customer_id', 'id', 'note', 'status']);
  assert.deepEqual(order.attributes.map((a) => a.type.key), ['timestamptz', 'uuid', 'uuid', 'text', 'order_status']);
  assert.deepEqual(
    order.attributes.map((a) => a.type.label),
    ['Timestamp', 'uuid', 'uuid', 'string', 'enum order_status'],
  );
  const customerId = order.attributes.find((a) => a.name === 'customer_id');
  assert.deepEqual(customerId?.reference, { kind: 'reference', target: 'customer' });

  assert.deepEqual(image.enumTypes, [
    { name: 'order_status', values: ['ORDER_STATUS_NEW', 'ORDER_STATUS_PAID'] },
  ]);
});

test('ожидаемый образ учебной модели для opensearch', async () => {
  const image = new ModelDraftImageBuilder().build(await trainingModel(), 'opensearch');

  assert.deepEqual(image.entities.map((e) => e.name), ['customer', 'order']);

  const order = image.entities[1];
  assert.deepEqual(order.attributes.map((a) => a.name), ['created_at', 'customer_id', 'id', 'note', 'status']);
  assert.deepEqual(order.attributes.map((a) => a.type.key), ['date', 'keyword', 'keyword', 'text+keyword', 'keyword']);

  for (const entity of image.entities) {
    for (const attribute of entity.attributes) {
      assert.equal(attribute.nullable, undefined, 'opensearch не выражает обязательность');
      assert.equal(attribute.identifier, undefined, 'opensearch не выражает идентификатор');
      assert.equal(attribute.reference, undefined, 'opensearch не выражает ссылку');
    }
  }
  assert.deepEqual(image.enumTypes, []);
});

test('ключи словаря: построитель даёт те же ключи, что функции словаря', async () => {
  const model = await trainingModel();
  const enumTypeNames = new Map([['forge.example.OrderStatus', 'order_status']]);
  const types: readonly AttributeType[] = model.entities
    .flatMap((entity) => entity.attributes.map((attribute) => attribute.type));

  const builder = new ModelDraftImageBuilder();
  const pgImage = builder.build(model, 'postgresql');
  const osImage = builder.build(model, 'opensearch');
  const pgKeys = new Set(pgImage.entities.flatMap((e) => e.attributes.map((a) => a.type.key)));
  const osKeys = new Set(osImage.entities.flatMap((e) => e.attributes.map((a) => a.type.key)));

  for (const type of types) {
    assert.ok(
      pgKeys.has(postgresColumnType(type, enumTypeNames)),
      `postgres-ключ для ${JSON.stringify(type)}`,
    );
    assert.ok(
      osKeys.has(opensearchPropertySignature(opensearchPropertyType(type)).key),
      `opensearch-ключ для ${JSON.stringify(type)}`,
    );
  }
});

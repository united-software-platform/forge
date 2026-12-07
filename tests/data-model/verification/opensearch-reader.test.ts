// Задача 4.4: читатель opensearch на фикстуре _mapping с добавленными чужим
// и системным индексами — поля учебной модели, лишние индексы отсеяны,
// text без подключа и object дают ключи и подписи из спеки.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { OpensearchSchemaReader } from '../../../src/data-model/verification/infrastructure/opensearch/schema-reader.ts';
import type { MappingFetch } from '../../../src/data-model/verification/infrastructure/opensearch/schema-reader.ts';

const fixturePath = join(import.meta.dirname, 'fixtures/opensearch/mapping.json');

interface RecordedFetch {
  readonly fetch: MappingFetch;
  readonly urls: readonly string[];
}

/** Ответ _mapping вводится параметром; URL запоминается. */
function fakeFetch(body: unknown): RecordedFetch {
  const urls: string[] = [];
  return {
    urls,
    fetch: async (url) => {
      urls.push(url);
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify(body),
      };
    },
  };
}

const CONNECTION = {
  kind: 'opensearch',
  host: '127.0.0.1',
  port: 9200,
  user: 'admin',
  password: 'secret',
  indexPrefix: 'forge_fix_',
} as const;

test('поля учебной модели читаются, чужой и системный индексы отсеяны', async () => {
  const body = JSON.parse(await readFile(fixturePath, 'utf8')) as Record<string, unknown>;
  body['other_order'] = { mappings: { properties: { id: { type: 'keyword' } } } };
  body['.opensearch-observability'] = {
    mappings: { properties: { data: { type: 'keyword' } } },
  };

  const recorded = fakeFetch(body);
  const image = await new OpensearchSchemaReader(recorded.fetch).read(CONNECTION);

  assert.equal(
    recorded.urls[0],
    'https://127.0.0.1:9200/forge_fix_*/_mapping',
    'запрос идёт по шаблону префикса',
  );
  assert.deepEqual(image.entities.map((e) => e.name), ['customer', 'order']);

  const order = image.entities[1];
  assert.deepEqual(order.attributes.map((a) => a.name), [
    'created_at', 'customer_id', 'id', 'note', 'status',
  ]);
  assert.deepEqual(order.attributes.map((a) => a.type.key), [
    'date', 'keyword', 'keyword', 'text+keyword', 'keyword',
  ]);
  assert.deepEqual(image.enumTypes, []);
});

test('пустой префикс даёт шаблон * и читает все несистемные индексы', async () => {
  const body = {
    customer: { mappings: { properties: { id: { type: 'keyword' } } } },
    order: { mappings: { properties: { id: { type: 'keyword' } } } },
    other_order: { mappings: { properties: { id: { type: 'keyword' } } } },
    '.opensearch-observability': { mappings: { properties: { data: { type: 'keyword' } } } },
  };

  const recorded = fakeFetch(body);
  const image = await new OpensearchSchemaReader(recorded.fetch).read({
    ...CONNECTION,
    indexPrefix: '',
  });

  assert.equal(recorded.urls[0], 'https://127.0.0.1:9200/*/_mapping');
  assert.deepEqual(image.entities.map((e) => e.name), ['customer', 'order', 'other_order']);
});

test('text без подключа keyword и object дают ключи и подписи из спеки', async () => {
  const body = JSON.parse(await readFile(fixturePath, 'utf8')) as Record<string, unknown>;
  const order = body['forge_fix_order'] as {
    mappings: { properties: Record<string, unknown> };
  };
  order.mappings.properties.note = { type: 'text' };
  order.mappings.properties.extra = { type: 'object' };
  order.mappings.properties.inner = { properties: { deep: { type: 'keyword' } } };

  const image = await new OpensearchSchemaReader(fakeFetch(body).fetch).read(CONNECTION);

  const orderEntity = image.entities.find((e) => e.name === 'order');
  assert.deepEqual(orderEntity?.attributes.find((a) => a.name === 'note')?.type, {
    key: 'text',
    label: 'text без подключа keyword',
  });
  assert.deepEqual(orderEntity?.attributes.find((a) => a.name === 'extra')?.type, {
    key: 'object',
    label: 'object',
  });
  assert.deepEqual(orderEntity?.attributes.find((a) => a.name === 'inner')?.type, {
    key: 'object',
    label: 'object',
  });
});

test('недоступная служба — ошибка с именем службы', async () => {
  const failing: MappingFetch = async () => {
    throw new TypeError('fetch failed');
  };
  await assert.rejects(
    new OpensearchSchemaReader(failing).read(CONNECTION),
    /OpenSearch \(127\.0\.0\.1:9200\) недоступна/,
  );
});

test('ошибочный ответ _mapping — ошибка с кодом статуса', async () => {
  const errored: MappingFetch = async () => ({
    ok: false,
    status: 401,
    text: async () => 'Unauthorized',
  });
  await assert.rejects(
    new OpensearchSchemaReader(errored).read(CONNECTION),
    /HTTP 401/,
  );
});

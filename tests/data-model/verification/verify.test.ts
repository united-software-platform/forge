// Задача 2.3: правило сверки — по тесту на сценарий спеки о PostgreSQL, OpenSearch
// и равенстве. Обе стороны задаются образами цели; служб не нужно.

import test from 'node:test';
import assert from 'node:assert/strict';
import { verify } from '../../../src/data-model/verification/domain/verify.ts';
import type {
  ImageAttribute,
  ImageEntity,
  ImageEnumType,
  TargetImage,
  TypeValue,
} from '../../../src/data-model/verification/domain/image.ts';

// Подписи обязательности черновика и базы данных.
const REQUIRED = { value: false, label: 'обязательный' } as const;
const NULLABLE = { value: true, label: 'допускает NULL' } as const;
const NOT_NULL = { value: false, label: 'NOT NULL' } as const;
const NULLABLE_BASE = { value: true, label: 'допускает NULL' } as const;

function attribute(
  name: string,
  type: TypeValue,
  extra: Partial<Omit<ImageAttribute, 'name' | 'type'>> = {},
): ImageAttribute {
  return { name, type, ...extra };
}

function entity(name: string, attributes: readonly ImageAttribute[]): ImageEntity {
  return { name, attributes };
}

function image(
  entities: readonly ImageEntity[],
  enumTypes: readonly ImageEnumType[] = [],
): TargetImage {
  return { entities, enumTypes };
}

/** Черновик Сущности customer учебной модели для postgresql. */
function draftCustomer(): ImageEntity {
  return entity('customer', [
    attribute('id', { key: 'uuid', label: 'uuid' }, { nullable: REQUIRED, identifier: { kind: 'identifier' } }),
    attribute('birth_date', { key: 'date', label: 'Date' }, { nullable: REQUIRED, identifier: { kind: 'none' } }),
    attribute('name', { key: 'text', label: 'string' }, { nullable: REQUIRED, identifier: { kind: 'none' } }),
    attribute('note', { key: 'text', label: 'string' }, { nullable: NULLABLE, identifier: { kind: 'none' } }),
  ]);
}

/** Черновик Сущности order учебной модели для postgresql. */
function draftOrder(): ImageEntity {
  return entity('order', [
    attribute('id', { key: 'uuid', label: 'uuid' }, { nullable: REQUIRED, identifier: { kind: 'identifier' } }),
    attribute('created_at', { key: 'timestamptz', label: 'Timestamp' }, { nullable: REQUIRED, identifier: { kind: 'none' } }),
    attribute('customer_id', { key: 'uuid', label: 'uuid' }, {
      nullable: REQUIRED,
      identifier: { kind: 'none' },
      reference: { kind: 'reference', target: 'customer' },
    }),
    attribute('note', { key: 'text', label: 'string' }, { nullable: NULLABLE, identifier: { kind: 'none' } }),
    attribute('status', { key: 'order_status', label: 'enum order_status' }, { nullable: REQUIRED, identifier: { kind: 'none' } }),
  ]);
}

/** Прочитанный образ таблицы customer после верного наката. */
function readCustomer(overrides: Partial<Record<string, Partial<ImageAttribute>>> = {}): ImageEntity {
  const base = (name: string, type: TypeValue, nullable: typeof NOT_NULL | typeof NULLABLE_BASE): ImageAttribute =>
    attribute(name, type, {
      nullable,
      identifier: name === 'id' ? { kind: 'identifier' } : { kind: 'absent' },
      reference: { kind: 'none' },
      ...overrides[name],
    });
  return entity('customer', [
    base('id', { key: 'uuid', label: 'uuid' }, NOT_NULL),
    base('birth_date', { key: 'date', label: 'date' }, NOT_NULL),
    base('name', { key: 'text', label: 'text' }, NOT_NULL),
    base('note', { key: 'text', label: 'text' }, NULLABLE_BASE),
  ]);
}

/** Прочитанный образ таблицы order после верного наката. */
function readOrder(overrides: Partial<Record<string, Partial<ImageAttribute>>> = {}): ImageEntity {
  const base = (name: string, type: TypeValue, nullable: typeof NOT_NULL | typeof NULLABLE_BASE): ImageAttribute =>
    attribute(name, type, {
      nullable,
      identifier: name === 'id' ? { kind: 'identifier' } : { kind: 'absent' },
      reference: name === 'customer_id' ? { kind: 'reference', target: 'customer' } : { kind: 'none' },
      ...overrides[name],
    });
  return entity('order', [
    base('id', { key: 'uuid', label: 'uuid' }, NOT_NULL),
    base('created_at', { key: 'timestamptz', label: 'timestamptz' }, NOT_NULL),
    base('customer_id', { key: 'uuid', label: 'uuid' }, NOT_NULL),
    base('note', { key: 'text', label: 'text' }, NULLABLE_BASE),
    base('status', { key: 'order_status', label: 'order_status' }, NOT_NULL),
  ]);
}

const orderStatus = (values: readonly string[] = ['ORDER_STATUS_NEW', 'ORDER_STATUS_PAID']): ImageEnumType => ({
  name: 'order_status',
  values,
});

test('верный накат учебной модели сходится целиком', () => {
  const draft = image([draftCustomer(), draftOrder()], [orderStatus()]);
  const read = image([readCustomer(), readOrder()], [orderStatus()]);
  assert.deepEqual(verify(draft, read), []);
});

test('пустые образы сходятся', () => {
  assert.deepEqual(verify(image([]), image([])), []);
});

test('нет колонки: Атрибут — нет в базе с типом и отметкой NULL', () => {
  const draft = image([draftCustomer()]);
  const read = image([
    entity('customer', readCustomer().attributes.filter((a) => a.name !== 'note')),
  ]);
  assert.deepEqual(verify(draft, read), [
    { kind: 'attributeMissing', object: 'customer.note', draft: 'string, допускает NULL' },
  ]);
});

test('обязательный Атрибут без отметки NULL — только тип', () => {
  const draft = image([draftCustomer()]);
  const read = image([
    entity('customer', readCustomer().attributes.filter((a) => a.name !== 'name')),
  ]);
  assert.deepEqual(verify(draft, read), [
    { kind: 'attributeMissing', object: 'customer.name', draft: 'string' },
  ]);
});

test('нет таблицы: Сущность — нет в базе', () => {
  const draft = image([draftOrder()], [orderStatus()]);
  const read = image([]);
  assert.deepEqual(verify(draft, read), [
    { kind: 'entityMissing', object: 'order' },
    { kind: 'enumMismatch', object: 'order_status', draft: 'ORDER_STATUS_NEW, ORDER_STATUS_PAID' },
  ]);
});

test('лишняя таблица: Сущность — есть в базе, нет в черновике', () => {
  const draft = image([]);
  const read = image([readCustomer(), entity('audit_log', [attribute('id', { key: 'uuid', label: 'uuid' })])]);
  // Порядок возврата — обход прочитанного образа; сортировку задаёт отчёт.
  assert.deepEqual(verify(draft, read), [
    { kind: 'entityExtra', object: 'customer' },
    { kind: 'entityExtra', object: 'audit_log' },
  ]);
});

test('тип расходится: enum против text', () => {
  const draft = image([draftOrder()], [orderStatus()]);
  const read = image(
    [readOrder({ status: { type: { key: 'text', label: 'text' } } })],
    [orderStatus()],
  );
  assert.deepEqual(verify(draft, read), [
    { kind: 'typeMismatch', object: 'order.status', draft: 'enum order_status', base: 'text' },
  ]);
});

test('uuid без внешнего ключа не равен ссылке', () => {
  const draft = image([draftCustomer(), draftOrder()], [orderStatus()]);
  const read = image([
    readCustomer(),
    readOrder({ customer_id: { reference: { kind: 'none' } } }),
  ], [orderStatus()]);
  assert.deepEqual(verify(draft, read), [
    { kind: 'referenceMismatch', object: 'order.customer_id', draft: 'ссылка на customer', base: 'внешнего ключа нет' },
  ]);
});

test('обязательность расходится', () => {
  const draft = image([draftCustomer()]);
  const read = image([readCustomer({ name: { nullable: NULLABLE_BASE } })]);
  assert.deepEqual(verify(draft, read), [
    { kind: 'nullableMismatch', object: 'customer.name', draft: 'обязательный', base: 'допускает NULL' },
  ]);
});

test('составной первичный ключ', () => {
  const draft = image([draftCustomer()]);
  const read = image([
    entity('customer', readCustomer().attributes.map((a) =>
      a.name === 'id' ? { ...a, identifier: { kind: 'composite', columns: ['id', 'name'] } } : a,
    )),
  ]);
  assert.deepEqual(verify(draft, read), [
    {
      kind: 'identifierMismatch',
      object: 'customer.id',
      draft: 'идентификатор',
      base: 'составной первичный ключ id, name',
    },
  ]);
});

test('первичного ключа нет', () => {
  const draft = image([draftCustomer()]);
  const read = image([
    entity('customer', readCustomer().attributes.map((a) =>
      a.name === 'id' ? { ...a, identifier: { kind: 'absent' } } : a,
    )),
  ]);
  assert.deepEqual(verify(draft, read), [
    { kind: 'identifierMismatch', object: 'customer.id', draft: 'идентификатор', base: 'без первичного ключа' },
  ]);
});

test('первичный ключ на другой колонке — расхождение на обеих колонках', () => {
  const draft = image([draftCustomer()]);
  const read = image([
    entity('customer', readCustomer().attributes.map((a) => {
      if (a.name === 'id') return { ...a, identifier: { kind: 'other' } };
      if (a.name === 'name') return { ...a, identifier: { kind: 'identifier' } };
      return a;
    })),
  ]);
  assert.deepEqual(verify(draft, read), [
    { kind: 'identifierMismatch', object: 'customer.id', draft: 'идентификатор', base: 'первичный ключ на другой колонке' },
    { kind: 'identifierMismatch', object: 'customer.name', base: 'идентификатор', draft: 'не идентификатор' },
  ]);
});

test('внешний ключ ведёт на другую таблицу', () => {
  const draft = image([draftCustomer(), draftOrder()], [orderStatus()]);
  const read = image([
    readCustomer(),
    readOrder({ customer_id: { reference: { kind: 'reference', target: 'audit_log' } } }),
  ], [orderStatus()]);
  assert.deepEqual(verify(draft, read), [
    { kind: 'referenceMismatch', object: 'order.customer_id', draft: 'ссылка на customer', base: 'ссылка на audit_log' },
  ]);
});

test('ссылки в черновике нет, а в базе есть', () => {
  const draft = image([draftOrder()], [orderStatus()]);
  const read = image([
    readOrder({ note: { reference: { kind: 'reference', target: 'audit_log' } } }),
  ], [orderStatus()]);
  assert.deepEqual(verify(draft, read), [
    { kind: 'referenceMismatch', object: 'order.note', base: 'ссылка на audit_log' },
  ]);
});

test('имя ограничения не сравнивается: образ его не несёт', () => {
  // Внешние ключи названы иначе (fk_customer_order против fk_order_customer_id),
  // но образ хранит только таблицу цели ссылки — расхождения нет.
  const draft = image([draftCustomer(), draftOrder()], [orderStatus()]);
  const read = image([readCustomer(), readOrder()], [orderStatus()]);
  assert.deepEqual(verify(draft, read), []);
});

test('значения перечисления переставлены', () => {
  const draft = image([draftOrder()], [orderStatus()]);
  const read = image([readOrder()], [orderStatus(['ORDER_STATUS_PAID', 'ORDER_STATUS_NEW'])]);
  assert.deepEqual(verify(draft, read), [
    {
      kind: 'enumMismatch',
      object: 'order_status',
      draft: 'ORDER_STATUS_NEW, ORDER_STATUS_PAID',
      base: 'ORDER_STATUS_PAID, ORDER_STATUS_NEW',
    },
  ]);
});

test('лишний тип enum в базе', () => {
  const draft = image([draftCustomer(), draftOrder()], [orderStatus()]);
  const read = image([readCustomer(), readOrder()], [
    orderStatus(),
    { name: 'legacy_status', values: ['LEGACY_ONE', 'LEGACY_TWO'] },
  ]);
  assert.deepEqual(verify(draft, read), [
    { kind: 'enumMismatch', object: 'legacy_status', base: 'LEGACY_ONE, LEGACY_TWO' },
  ]);
});

test('неиспользуемое перечисление не сверяется: в образ его не включает построитель', () => {
  // Черновик объявляет неиспользуемое перечисление, но ожидаемый образ несёт
  // только используемые Атрибутами — отсутствия в базе не видно, расхождения нет.
  const expected = image([draftOrder()], [orderStatus()]);
  const read = image([readOrder()], [orderStatus()]);
  assert.deepEqual(verify(expected, read), []);
});

// --- OpenSearch ---

/** Черновик order для opensearch: только имена и ключи типов. */
function osDraftOrder(): ImageEntity {
  return entity('order', [
    attribute('created_at', { key: 'date', label: 'Timestamp' }),
    attribute('customer_id', { key: 'keyword', label: 'uuid' }),
    attribute('id', { key: 'keyword', label: 'uuid' }),
    attribute('note', { key: 'text+keyword', label: 'string' }),
    attribute('status', { key: 'keyword', label: 'enum order_status' }),
  ]);
}

test('нет индекса: Сущность — нет в базе', () => {
  const draft = image([osDraftOrder()]);
  const read = image([]);
  assert.deepEqual(verify(draft, read), [
    { kind: 'entityMissing', object: 'order' },
  ]);
});

test('нет поля: Атрибут — нет в базе без отметки NULL', () => {
  const draft = image([osDraftOrder()]);
  const read = image([entity('order', osDraftOrder().attributes.filter((a) => a.name !== 'note'))]);
  assert.deepEqual(verify(draft, read), [
    { kind: 'attributeMissing', object: 'order.note', draft: 'string' },
  ]);
});

test('лишнее поле: Атрибут — есть в базе, нет в черновике', () => {
  const draft = image([osDraftOrder()]);
  const read = image([
    entity('order', [...osDraftOrder().attributes, attribute('extra', { key: 'keyword', label: 'keyword' })]),
  ]);
  assert.deepEqual(verify(draft, read), [
    { kind: 'attributeExtra', object: 'order.extra' },
  ]);
});

test('тип расходится: enum против integer', () => {
  const draft = image([osDraftOrder()]);
  const read = image([
    entity('order', osDraftOrder().attributes.map((a) =>
      a.name === 'status' ? attribute('status', { key: 'integer', label: 'integer' }) : a,
    )),
  ]);
  assert.deepEqual(verify(draft, read), [
    { kind: 'typeMismatch', object: 'order.status', draft: 'enum order_status', base: 'integer' },
  ]);
});

test('text без подключа keyword не равен string', () => {
  const draft = image([osDraftOrder()]);
  const read = image([
    entity('order', osDraftOrder().attributes.map((a) =>
      a.name === 'note' ? attribute('note', { key: 'text', label: 'text без подключа keyword' }) : a,
    )),
  ]);
  assert.deepEqual(verify(draft, read), [
    { kind: 'typeMismatch', object: 'order.note', draft: 'string', base: 'text без подключа keyword' },
  ]);
});

test('integer не равен long (int64)', () => {
  const draft = image([entity('doc', [attribute('count', { key: 'long', label: 'int64' })])]);
  const read = image([entity('doc', [attribute('count', { key: 'integer', label: 'integer' })])]);
  assert.deepEqual(verify(draft, read), [
    { kind: 'typeMismatch', object: 'doc.count', draft: 'int64', base: 'integer' },
  ]);
});

test('date не различает Timestamp и Date', () => {
  const draft = image([entity('doc', [
    attribute('birth_date', { key: 'date', label: 'Date' }),
    attribute('created_at', { key: 'date', label: 'Timestamp' }),
  ])]);
  const read = image([entity('doc', [
    attribute('birth_date', { key: 'date', label: 'date' }),
    attribute('created_at', { key: 'date', label: 'date' }),
  ])]);
  assert.deepEqual(verify(draft, read), []);
});

test('keyword не различает ссылку и перечисление', () => {
  const draft = image([entity('order', [
    attribute('customer_id', { key: 'keyword', label: 'uuid' }),
    attribute('status', { key: 'keyword', label: 'enum order_status' }),
  ])]);
  const read = image([entity('order', [
    attribute('customer_id', { key: 'keyword', label: 'keyword' }),
    attribute('status', { key: 'keyword', label: 'keyword' }),
  ])]);
  assert.deepEqual(verify(draft, read), []);
});

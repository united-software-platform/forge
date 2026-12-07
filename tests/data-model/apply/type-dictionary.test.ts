// Словарь типов Домена «Наката»: каждый тип Атрибута даёт тип колонки
// PostgreSQL и тип поля OpenSearch из спеки вывода данных наката.

import test from 'node:test';
import assert from 'node:assert/strict';
import { opensearchPropertyType, postgresColumnType } from '../../../src/data-model/apply/index.ts';

test('словарь: каждый тип даёт типы PostgreSQL и OpenSearch из спеки', () => {
  const enumTypes = new Map([['case.OrderStatus', 'order_status']]);

  const cases: [string, unknown, string, unknown][] = [
    ['идентификатор', { kind: 'identifier', idMessageFullName: 'case.CustomerId' }, 'uuid', { type: 'keyword' }],
    ['enum', { kind: 'enum', enumFullName: 'case.OrderStatus' }, 'order_status', { type: 'keyword' }],
    ['string', { kind: 'scalar', scalar: 'string' }, 'text', { type: 'text', fields: { keyword: { type: 'keyword' } } }],
    ['int32', { kind: 'scalar', scalar: 'int32' }, 'integer', { type: 'integer' }],
    ['int64', { kind: 'scalar', scalar: 'int64' }, 'bigint', { type: 'long' }],
    ['float', { kind: 'scalar', scalar: 'float' }, 'real', { type: 'float' }],
    ['double', { kind: 'scalar', scalar: 'double' }, 'double precision', { type: 'double' }],
    ['bool', { kind: 'scalar', scalar: 'bool' }, 'boolean', { type: 'boolean' }],
    ['bytes', { kind: 'scalar', scalar: 'bytes' }, 'bytea', { type: 'binary' }],
    ['Timestamp', { kind: 'timestamp' }, 'timestamptz', { type: 'date' }],
    ['Date', { kind: 'date' }, 'date', { type: 'date' }],
  ];

  for (const [title, type, pg, os] of cases) {
    assert.equal(postgresColumnType(type as never, enumTypes), pg, `PostgreSQL для ${title}`);
    assert.deepEqual(opensearchPropertyType(type as never), os, `OpenSearch для ${title}`);
  }
});

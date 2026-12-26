// Задача 1.1 изменения project-model-actions: общая часть разбора
// обозначения типа Атрибута — семь скаляров словаря, Timestamp и Date;
// именованные типы и неизвестные обозначения общей частью не разбираются.
// Чистый код Домена, buf не нужен.

import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCommonTypeDesignation } from '../../src/data-model/index.ts';

test('общая часть: семь скаляров словаря', () => {
  for (const scalar of ['string', 'int32', 'int64', 'float', 'double', 'bool', 'bytes']) {
    assert.deepEqual(parseCommonTypeDesignation(scalar), { kind: 'scalar', scalar }, scalar);
  }
});

test('общая часть: Timestamp и Date', () => {
  assert.deepEqual(parseCommonTypeDesignation('Timestamp'), { kind: 'timestamp' });
  assert.deepEqual(parseCommonTypeDesignation('Date'), { kind: 'date' });
});

test('общая часть: имена и неизвестные обозначения не разбираются', () => {
  // Имена перечислений и Сущностей разрешает потребитель по своему материалу.
  assert.equal(parseCommonTypeDesignation('OrderStatus'), null);
  assert.equal(parseCommonTypeDesignation('Customer'), null);
  assert.equal(parseCommonTypeDesignation('uint32'), null);
  assert.equal(parseCommonTypeDesignation(''), null);
});

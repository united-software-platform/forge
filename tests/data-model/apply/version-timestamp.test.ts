// Задача 1.1: объект-значение отметки времени — 14 цифр yyyyMMddHHmmss
// по компонентам UTC с точностью до минуты; шаг «плюс N минут» по календарю
// UTC переходит час, сутки и год.

import test from 'node:test';
import assert from 'node:assert/strict';
import { VersionTimestamp } from '../../../src/data-model/apply/index.ts';

test('момент времени даёт 14 цифр yyyyMMddHHmmss UTC до минуты', () => {
  const stamp = VersionTimestamp.fromInstant(new Date('2026-12-09T00:15:47Z'));
  assert.equal(stamp.digits, '20261209001500');
});

test('шаг переходит час, сутки и год: 2026-12-31 23:59 плюс два шага', () => {
  const base = VersionTimestamp.fromInstant(new Date('2026-12-31T23:59:00Z'));
  assert.equal(base.digits, '20261231235900');
  assert.equal(base.plusMinutes(1).digits, '20270101000000');
  assert.equal(base.plusMinutes(2).digits, '20270101000100');
});

test('шаг не меняет исходную отметку — объект неизменяем', () => {
  const base = VersionTimestamp.fromInstant(new Date('2026-12-09T00:15:00Z'));
  base.plusMinutes(1);
  assert.equal(base.digits, '20261209001500');
});

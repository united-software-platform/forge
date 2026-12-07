// Задача 4.5: отчёт на stdout — дрейф PostgreSQL даёт в точности строки спеки
// и итог «расхождений 2», при сходстве одна строка.

import test from 'node:test';
import assert from 'node:assert/strict';
import { StdoutReportWriter } from '../../../src/data-model/verification/infrastructure/stdout-report-writer.ts';

interface Capture {
  readonly lines: readonly string[];
}

function capture(target: 'postgresql' | 'opensearch', differences: Parameters<StdoutReportWriter['write']>[1]): Capture {
  const lines: string[] = [];
  const original = console.log;
  console.log = (line: string) => {
    lines.push(line);
  };
  try {
    new StdoutReportWriter().write(target, differences);
  } finally {
    console.log = original;
  }
  return { lines };
}

test('дрейф PostgreSQL даёт в точности строки спеки', () => {
  const { lines } = capture('postgresql', [
    { kind: 'entityExtra', object: 'audit_log' },
    { kind: 'attributeMissing', object: 'customer.note', draft: 'string, допускает NULL' },
  ]);
  // Порядок — по требованию детерминированности: сортировка по объекту.
  assert.deepEqual(lines, [
    'audit_log: Сущность — есть в базе, нет в черновике',
    'customer.note: Атрибут — нет в базе (в черновике string, допускает NULL)',
    'Цель postgresql: расхождений 2',
  ]);
});

test('сходство — одна строка итога', () => {
  const { lines } = capture('opensearch', []);
  assert.deepEqual(lines, ['Цель opensearch: сходится']);
});

test('стороны и перечни: опускание отсутствующей стороны, разделитель «; »', () => {
  const { lines } = capture('postgresql', [
    { kind: 'typeMismatch', object: 'order.status', draft: 'enum order_status', base: 'text' },
    { kind: 'referenceMismatch', object: 'order.note', base: 'ссылка на audit_log' },
    {
      kind: 'enumMismatch',
      object: 'order_status',
      draft: 'ORDER_STATUS_NEW, ORDER_STATUS_PAID',
      base: 'ORDER_STATUS_PAID, ORDER_STATUS_NEW',
    },
  ]);
  assert.deepEqual(lines, [
    'order.note: ссылка расходится (в базе ссылка на audit_log)',
    'order.status: тип расходится (в черновике enum order_status, в базе text)',
    'order_status: перечисление расходится (в черновике ORDER_STATUS_NEW, ORDER_STATUS_PAID; в базе ORDER_STATUS_PAID, ORDER_STATUS_NEW)',
    'Цель postgresql: расхождений 3',
  ]);
});

test('сортировка по объекту, виду и подписям — отчёт детерминирован', () => {
  const differences = [
    { kind: 'typeMismatch' as const, object: 'order.status', draft: 'enum order_status', base: 'text' },
    { kind: 'attributeMissing' as const, object: 'order.note', draft: 'string, допускает NULL' },
    { kind: 'entityMissing' as const, object: 'audit_log' },
    { kind: 'entityExtra' as const, object: 'audit_log' },
  ];
  const first = capture('postgresql', [...differences].reverse());
  const second = capture('postgresql', differences);
  assert.deepEqual(first.lines, second.lines, 'порядок входа не влияет на текст');
  assert.deepEqual(first.lines.slice(0, -1), [
    'audit_log: Сущность — нет в базе',
    'audit_log: Сущность — есть в базе, нет в черновике',
    'order.note: Атрибут — нет в базе (в черновике string, допускает NULL)',
    'order.status: тип расходится (в черновике enum order_status, в базе text)',
  ]);
});

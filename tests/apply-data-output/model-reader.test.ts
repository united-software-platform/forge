// Задача 2.3: из учебного проекта читаются две Сущности, перечисление,
// флаг proto3Optional и строки объявления.

import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { BufModelReader } from '../../src/apply-data-output/infrastructure/buf-model-reader.ts';

const projectDir = join(import.meta.dirname, 'project');

test('учебный проект читается через buf: Сущности, перечисление, строки', async () => {
  const reader = new BufModelReader(projectDir);
  const result = await reader.read();

  assert.equal(result.kind, 'module');
  if (result.kind !== 'module') return;

  const file = result.source.files.find((f) => f.name === 'forge/example/model.proto');
  assert.ok(file !== undefined, 'файл модели присутствует');

  // Две Сущности и два сообщения-идентификатора (пакетные файлы не входят).
  const names = file.messages.map((m) => m.name).sort();
  assert.deepEqual(names, ['Customer', 'CustomerId', 'Order', 'OrderId']);

  const order = file.messages.find((m) => m.name === 'Order');
  assert.ok(order !== undefined);

  // Строки объявления: сообщения и поля.
  assert.equal(order.line, 29, 'message Order объявлен в строке 29');
  const idField = order.fields.find((f) => f.name === 'id');
  assert.equal(idField?.line, 30, 'поле id объявлено в строке 30');

  // Флаг proto3Optional.
  const note = order.fields.find((f) => f.name === 'note');
  assert.equal(note?.proto3Optional, true, 'note объявлен с optional');
  assert.equal(note?.inOneof, true, 'optional попал в синтетический oneof');
  const createdAt = order.fields.find((f) => f.name === 'created_at');
  assert.equal(createdAt?.proto3Optional, undefined, 'created_at без optional');
  assert.equal(createdAt?.inOneof, false, 'created_at вне oneof');

  // Перечисление.
  const enumFile = result.source.files.find((f) => f.name === 'forge/example/model.proto');
  const orderStatus = enumFile?.enums.find((e) => e.name === 'OrderStatus');
  assert.ok(orderStatus !== undefined, 'перечисление OrderStatus прочитано');
  assert.deepEqual(
    orderStatus.values.map((v) => v.name),
    ['ORDER_STATUS_UNSPECIFIED', 'ORDER_STATUS_NEW', 'ORDER_STATUS_PAID'],
  );

  // Зависимости googleapis и well-known типы не считаются файлами модели.
  const fileNames = result.source.files.map((f) => f.name);
  assert.ok(!fileNames.includes('google/type/date.proto'));
  assert.ok(!fileNames.includes('google/protobuf/timestamp.proto'));
});

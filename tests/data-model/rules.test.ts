// Задачи 3.1–3.4: словарь типов и неподдерживаемые элементы, идентификатор,
// ссылка и охват Сущностей, имена и обязательность, нулевое значение enum,
// Нарушения со стабильным порядком.
// Задача 3.1 изменения apply-data-per-project: короткие имена Сущностей
// и перечислений уникальны во всех пакетах модуля — повтор имени в другом
// пакете называет файлы и строки обоих объявлений; модуль одного пакета —
// без нарушений.

import test from 'node:test';
import assert from 'node:assert/strict';
import { buildModel } from '../../src/data-model/index.ts';
import { toSnakeCase } from '../../src/data-model/index.ts';
import type {
  ModelSource,
  SourceEnum,
  SourceField,
  SourceFile,
  SourceMessage,
} from '../../src/data-model/index.ts';

const PKG = 'case';

function field(name: string, overrides: Partial<SourceField> = {}): SourceField {
  return {
    name,
    number: 1,
    label: 'LABEL_OPTIONAL',
    type: 'TYPE_STRING',
    inOneof: false,
    line: 10,
    ...overrides,
  };
}

function message(name: string, fields: SourceField[], line = 5): SourceMessage {
  return { name, fullName: `${PKG}.${name}`, fields, line };
}

function entityMessage(name: string, extra: SourceField[], line = 5): SourceMessage {
  return {
    name,
    fullName: `${PKG}.${name}`,
    line,
    fields: [
      field('id', { type: 'TYPE_MESSAGE', typeName: `.${PKG}.${name}Id`, line }),
      ...extra,
    ],
  };
}

function idMessage(name: string): SourceMessage {
  return message(name, [field('value')]);
}

function enumMessage(): SourceEnum {
  return {
    name: 'OrderStatus',
    fullName: `${PKG}.OrderStatus`,
    line: 3,
    values: [
      { name: 'ORDER_STATUS_UNSPECIFIED', number: 0 },
      { name: 'ORDER_STATUS_NEW', number: 1 },
      { name: 'ORDER_STATUS_PAID', number: 2 },
    ],
  };
}

function source(messages: SourceMessage[], enums: SourceEnum[] = []): ModelSource {
  const file: SourceFile = { name: 'case/model.proto', package: PKG, messages, enums };
  return { files: [file] };
}

function modelOf(messages: SourceMessage[], enums: SourceEnum[] = []) {
  return buildModel(source(messages, enums));
}

/** Сущность в другом пакете модуля: файл по адресу пакета. */
function entityIn(pkg: string, fileName: string, name: string, line: number): SourceFile {
  return {
    name: fileName,
    package: pkg,
    messages: [
      {
        name: `${name}Id`,
        fullName: `${pkg}.${name}Id`,
        line: line - 1,
        fields: [field('value')],
      },
      {
        name,
        fullName: `${pkg}.${name}`,
        line,
        fields: [field('id', { type: 'TYPE_MESSAGE', typeName: `.${pkg}.${name}Id`, line })],
      },
    ],
    enums: [],
  };
}

/** Перечисление в другом пакете модуля. */
function enumIn(pkg: string, fileName: string, name: string, line: number): SourceFile {
  return {
    name: fileName,
    package: pkg,
    messages: [],
    enums: [
      {
        name,
        fullName: `${pkg}.${name}`,
        line,
        values: [
          { name: `${name.toUpperCase()}_UNSPECIFIED`, number: 0 },
          { name: `${name.toUpperCase()}_ONE`, number: 1 },
        ],
      },
    ],
  };
}

test('словарь закрыт: uint32, sint32, sfixed32 — нарушение', () => {
  for (const protoType of ['TYPE_UINT32', 'TYPE_SINT32', 'TYPE_SFIXED32']) {
    const { violations } = modelOf([
      idMessage('DocId'),
      entityMessage('Doc', [field('count', { type: protoType, line: 20 })]),
    ]);
    assert.equal(violations.length, 1, `${protoType} даёт нарушение`);
    assert.match(violations[0].message, /вне словаря/);
    assert.equal(violations[0].line, 20);
  }
});

test('repeated, вложенное сообщение, map, настоящий oneof — нарушение', () => {
  const badFields: SourceField[] = [
    field('tags', { label: 'LABEL_REPEATED', line: 11 }),
    field('inner', { type: 'TYPE_MESSAGE', typeName: '.case.Inner', line: 12 }),
    field('counts', { type: 'TYPE_MESSAGE', typeName: '.case.Doc.CountsEntry', mapEntryTarget: true, line: 13 }),
    field('choice', { inOneof: true, line: 14 }),
  ];
  const { violations } = modelOf([idMessage('DocId'), entityMessage('Doc', badFields)]);
  assert.equal(violations.length, 4);
  assert.match(violations[0].message, /список \(repeated\)/);
  assert.match(violations[1].message, /вне словаря/);
  assert.match(violations[2].message, /map/);
  assert.match(violations[3].message, /oneof/);
  assert.deepEqual(violations.map((v) => v.line), [11, 12, 13, 14]);
});

test('синтетический oneof поля с optional нарушения не даёт', () => {
  const { model, violations } = modelOf([
    idMessage('DocId'),
    entityMessage('Doc', [field('note', { inOneof: true, proto3Optional: true })]),
  ]);
  assert.equal(violations.length, 0);
  const doc = model.entities.find((e) => e.name === 'Doc');
  assert.equal(doc?.attributes.find((a) => a.name === 'note')?.optional, true);
});

test('сообщение-идентификатор не становится Сущностью', () => {
  const { model } = modelOf([
    idMessage('OrderStatusId'),
    entityMessage('Order', []),
    idMessage('OrderId'),
  ]);
  assert.deepEqual(model.entities.map((e) => e.name), ['Order']);
});

test('корректная ссылка распознаётся идентификатором цели', () => {
  const { model, violations } = modelOf([
    idMessage('OrderId'),
    idMessage('CustomerId'),
    entityMessage('Order', [field('customer_id', { type: 'TYPE_MESSAGE', typeName: '.case.CustomerId' })]),
    entityMessage('Customer', []),
  ]);
  assert.equal(violations.length, 0);
  const order = model.entities.find((e) => e.name === 'Order');
  const reference = order?.attributes.find((a) => a.name === 'customer_id');
  assert.deepEqual(reference?.type, { kind: 'identifier', idMessageFullName: 'case.CustomerId' });
});

test('неизвестная цель ссылки — нарушение', () => {
  const { violations } = modelOf([
    idMessage('OrderId'),
    idMessage('BarId'),
    entityMessage('Order', [field('bar', { type: 'TYPE_MESSAGE', typeName: '.case.BarId', line: 21 })]),
  ]);
  assert.equal(violations.length, 1);
  assert.match(violations[0].message, /ссылка на неизвестную Сущность/);
  assert.equal(violations[0].line, 21);
});

test('Сущность без id — нарушение', () => {
  const { violations } = modelOf([
    idMessage('OrderId'),
    message('Address', [field('city'), field('street')], 30),
  ]);
  assert.equal(violations.length, 1);
  assert.match(violations[0].message, /без идентификатора/);
  assert.equal(violations[0].line, 30);
});

test('имена: OrderItem -> order_item, OrderStatus -> order_status', () => {
  assert.equal(toSnakeCase('OrderItem'), 'order_item');
  assert.equal(toSnakeCase('OrderStatus'), 'order_status');
});

test('обязательность: поле без optional обязательно, с optional — нет', () => {
  const { model } = modelOf([
    idMessage('DocId'),
    entityMessage('Doc', [
      field('title'),
      field('note', { proto3Optional: true }),
    ]),
  ]);
  const doc = model.entities.find((e) => e.name === 'Doc');
  assert.equal(doc?.attributes.find((a) => a.name === 'title')?.optional, false);
  assert.equal(doc?.attributes.find((a) => a.name === 'note')?.optional, true);
});

test('нулевое значение enum не входит в тип', () => {
  const { model, violations } = modelOf(
    [
      idMessage('OrderItemId'),
      entityMessage('OrderItem', [
        field('status', { type: 'TYPE_ENUM', typeName: '.case.OrderStatus' }),
      ]),
    ],
    [enumMessage()],
  );
  assert.equal(violations.length, 0);
  const orderStatus = model.enums.find((e) => e.name === 'OrderStatus');
  assert.deepEqual(orderStatus?.values, ['ORDER_STATUS_NEW', 'ORDER_STATUS_PAID']);
});

test('нарушения собираются все, в стабильном порядке', () => {
  const messages = () => [
    idMessage('DocId'),
    entityMessage('Doc', [
      field('count', { type: 'TYPE_UINT32', line: 12 }),
      field('tags', { label: 'LABEL_REPEATED', line: 11 }),
    ]),
    message('Address', [field('city')], 20),
  ];
  const first = buildModel(source(messages()));
  const second = buildModel(source(messages()));

  assert.equal(first.violations.length, 3);
  assert.deepEqual(
    first.violations.map((v) => [v.file, v.line]),
    [
      ['case/model.proto', 11],
      ['case/model.proto', 12],
      ['case/model.proto', 20],
    ],
  );
  assert.deepEqual(first.violations, second.violations, 'порядок повторяется от запуска к запуску');
});

test('повтор имени Сущности в двух пакетах — нарушение с файлами и строками обоих', () => {
  const { violations } = buildModel({
    files: [
      entityIn('experience.orders', 'experience/orders/v1/orders.proto', 'User', 7),
      entityIn('experience.user', 'experience/user/v1/user.proto', 'User', 9),
    ],
  });
  assert.equal(violations.length, 1);
  const violation = violations[0];
  assert.equal(violation.file, 'experience/user/v1/user.proto', 'нарушение стоит на втором объявлении');
  assert.equal(violation.line, 9);
  assert.match(violation.message, /Имя элемента схемы User занято: Сущность уже объявлена в experience\/orders\/v1\/orders\.proto:7/);
  assert.match(violation.message, /уникальны во всех пакетах модуля/);
});

test('повтор имени перечисления в двух пакетах — нарушение', () => {
  const { violations } = buildModel({
    files: [
      enumIn('experience.orders', 'experience/orders/v1/orders.proto', 'Status', 3),
      enumIn('experience.user', 'experience/user/v1/user.proto', 'Status', 4),
    ],
  });
  assert.equal(violations.length, 1);
  assert.equal(violations[0].file, 'experience/user/v1/user.proto');
  assert.match(violations[0].message, /Имя элемента схемы Status занято: перечисление уже объявлено в experience\/orders\/v1\/orders\.proto:3/);
});

test('имя Сущности занято перечислением другого пакета — нарушение', () => {
  const { violations } = buildModel({
    files: [
      enumIn('experience.user', 'experience/user/v1/user.proto', 'Role', 3),
      entityIn('experience.orders', 'experience/orders/v1/orders.proto', 'Role', 8),
    ],
  });
  assert.equal(violations.length, 1);
  assert.equal(violations[0].file, 'experience/user/v1/user.proto');
  assert.equal(violations[0].line, 3);
  assert.match(violations[0].message, /Имя элемента схемы Role занято: Сущность уже объявлена в experience\/orders\/v1\/orders\.proto:8, здесь — перечисление/);
  assert.doesNotMatch(violations[0].message, /объявлена, здесь — перечисление/);
});

test('модуль одного пакета и разные имена в разных пакетах — без нарушений', () => {
  const single = modelOf([
    idMessage('DocId'),
    entityMessage('Doc', [field('status', { type: 'TYPE_ENUM', typeName: '.case.OrderStatus' })]),
  ], [enumMessage()]);
  assert.deepEqual(single.violations, []);

  const differentNames = buildModel({
    files: [
      entityIn('experience.orders', 'experience/orders/v1/orders.proto', 'Order', 6),
      entityIn('experience.user', 'experience/user/v1/user.proto', 'User', 5),
      enumIn('experience.user', 'experience/user/v1/user.proto', 'UserRole', 12),
    ],
  });
  assert.deepEqual(differentNames.violations, []);
  assert.deepEqual(
    differentNames.model.entities.map((entity) => entity.fullName),
    ['experience.orders.Order', 'experience.user.User'],
    'Сущность несёт полное имя пакета',
  );
});

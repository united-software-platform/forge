// Задачи 2.1–2.2 и 1.4: правила имён и план правки — чистый код Домена, buf
// не нужен. Сценарии требований «Имена», «Имя пакета вне правил» и «Расположение
// записи» дельты model-formation: занятость, существование, тип в словаре,
// номера, пространство имён записи и пакеты.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  enumValuePrefix,
  isPackageName,
  isPascalCase,
  isReservedTypeName,
  isSnakeCase,
  isUpperSnakeCase,
  ModuleNamespace,
} from '../../../src/data-model/data-modeling/domain/names.ts';
import {
  planAddAttribute,
  planAddEntity,
  planAddEnum,
  planAddEnumValue,
} from '../../../src/data-model/data-modeling/domain/plan.ts';
import { buildModel } from '../../../src/data-model/index.ts';
import type { DomainModel } from '../../../src/data-model/index.ts';
import type { ModelSource } from '../../../src/data-model/index.ts';

test('имена: Сущность и перечисление — PascalCase', () => {
  assert.equal(isPascalCase('Customer'), true);
  assert.equal(isPascalCase('OrderStatus'), true);
  // Сценарий «Сущность в нижнем регистре»: add-entity customer — отказ.
  assert.equal(isPascalCase('customer'), false);
  assert.equal(isPascalCase('order_status'), false);
  assert.equal(isPascalCase(''), false);
});

test('имена: Атрибут — snake_case', () => {
  assert.equal(isSnakeCase('birth_date'), true);
  assert.equal(isSnakeCase('name2'), true);
  // Сценарий «Атрибут в верблюжьем регистре»: firstName — отказ.
  assert.equal(isSnakeCase('firstName'), false);
  assert.equal(isSnakeCase('_name'), false);
  assert.equal(isSnakeCase('name_'), false);
});

test('имена: значение перечисления — верхний регистр через подчёркивание', () => {
  assert.equal(isUpperSnakeCase('NEW'), true);
  assert.equal(isUpperSnakeCase('PAID_IN_FULL'), true);
  // Сценарий «Значение в нижнем регистре»: new — отказ.
  assert.equal(isUpperSnakeCase('new'), false);
  assert.equal(isUpperSnakeCase('New'), false);
});

test('имена: Timestamp и Date заняты обозначениями типов', () => {
  // Сценарий «Имя занято обозначением типа»: add-entity Date — отказ.
  assert.equal(isReservedTypeName('Date'), true);
  assert.equal(isReservedTypeName('Timestamp'), true);
  assert.equal(isReservedTypeName('Customer'), false);
});

test('префикс значения перечисления выводится из имени', () => {
  assert.equal(enumValuePrefix('OrderStatus'), 'ORDER_STATUS_');
  assert.equal(enumValuePrefix('Status'), 'STATUS_');
});

test('имя пакета вне правил: дефис и пустые сегменты отклоняются', () => {
  // Сценарий «Имя пакета вне правил»: init shop-orders — отказ.
  assert.equal(isPackageName('shop.orders'), true);
  assert.equal(isPackageName('shop'), true);
  assert.equal(isPackageName('shop-orders'), false);
  assert.equal(isPackageName('Shop.Orders'), false);
  assert.equal(isPackageName('shop..orders'), false);
  assert.equal(isPackageName(''), false);
});

// Фикстура: модуль с Customer (поля id=1, name=2, note=3), Order (id=1,
// customer_id=2), перечислением OrderStatus (значения 0..2) в файле модели
// пространства имён записи shop + orders.

const PKG = 'shop.orders.v1';
const NS = ModuleNamespace.from('shop', 'orders');
const MODEL_FILE_NAME = 'shop/orders/v1/orders.proto';

function trainingSource(): ModelSource {
  return {
    files: [
      {
        name: MODEL_FILE_NAME,
        package: PKG,
        messages: [
          {
            name: 'CustomerId', fullName: `${PKG}.CustomerId`, line: 5,
            fields: [{ name: 'value', number: 1, label: 'LABEL_OPTIONAL', type: 'TYPE_STRING', inOneof: false, line: 6 }],
          },
          {
            name: 'OrderId', fullName: `${PKG}.OrderId`, line: 8,
            fields: [{ name: 'value', number: 1, label: 'LABEL_OPTIONAL', type: 'TYPE_STRING', inOneof: false, line: 9 }],
          },
          {
            name: 'Customer', fullName: `${PKG}.Customer`, line: 11,
            fields: [
              { name: 'id', number: 1, label: 'LABEL_OPTIONAL', type: 'TYPE_MESSAGE', typeName: `.${PKG}.CustomerId`, inOneof: false, line: 12 },
              { name: 'name', number: 2, label: 'LABEL_OPTIONAL', type: 'TYPE_STRING', inOneof: false, line: 13 },
              { name: 'note', number: 3, label: 'LABEL_OPTIONAL', type: 'TYPE_STRING', proto3Optional: true, inOneof: true, line: 14 },
            ],
          },
          {
            name: 'Order', fullName: `${PKG}.Order`, line: 16,
            fields: [
              { name: 'id', number: 1, label: 'LABEL_OPTIONAL', type: 'TYPE_MESSAGE', typeName: `.${PKG}.OrderId`, inOneof: false, line: 17 },
              { name: 'customer_id', number: 2, label: 'LABEL_OPTIONAL', type: 'TYPE_MESSAGE', typeName: `.${PKG}.CustomerId`, inOneof: false, line: 18 },
            ],
          },
        ],
        enums: [
          {
            name: 'OrderStatus', fullName: `${PKG}.OrderStatus`, line: 20,
            values: [
              { name: 'ORDER_STATUS_UNSPECIFIED', number: 0 },
              { name: 'ORDER_STATUS_NEW', number: 1 },
              { name: 'ORDER_STATUS_PAID', number: 2 },
            ],
          },
        ],
      },
    ],
  };
}

function modelOf(source: ModelSource): DomainModel {
  return buildModel(source).model;
}

test('план add-entity: новая Сущность в существующий model.proto', () => {
  const result = planAddEntity(modelOf(trainingSource()), trainingSource(), 'Invoice', NS);
  assert.deepEqual(result, {
    plan: { kind: 'add-entity', file: 'proto/shop/orders/v1/orders.proto', createFile: false, entityName: 'Invoice' },
  });
});

test('план add-entity: имя занято сообщением, перечислением и идентификатором', () => {
  const source = trainingSource();
  const model = modelOf(source);

  assert.ok('violations' in planAddEntity(model, source, 'Customer', NS));
  assert.ok('violations' in planAddEntity(model, source, 'OrderStatus', NS));
  // Сценарий «Идентификатор уже есть»: CustomerId есть, Customer тоже —
  // занятость сообщения перекрывает; отдельно — сообщение без Сущности.
  const onlyId: ModelSource = {
    files: [{
      name: MODEL_FILE_NAME, package: PKG,
      messages: [{
        name: 'InvoiceId', fullName: `${PKG}.InvoiceId`, line: 1,
        fields: [{ name: 'value', number: 1, label: 'LABEL_OPTIONAL', type: 'TYPE_STRING', inOneof: false, line: 2 }],
      }],
      enums: [],
    }],
  };
  const refused = planAddEntity(modelOf(onlyId), onlyId, 'Invoice', NS);
  assert.ok('violations' in refused);
  assert.match(refused.violations.join('; '), /InvoiceId уже есть/);
});

test('план add-entity: файла модели нет — создаётся с пакетом пространства имён', () => {
  const source: ModelSource = {
    files: [{
      name: 'shop/orders/v1/order.proto', package: PKG,
      messages: [
        {
          name: 'OrderId', fullName: `${PKG}.OrderId`, line: 3,
          fields: [{ name: 'value', number: 1, label: 'LABEL_OPTIONAL', type: 'TYPE_STRING', inOneof: false, line: 4 }],
        },
        {
          name: 'Order', fullName: `${PKG}.Order`, line: 6,
          fields: [
            { name: 'id', number: 1, label: 'LABEL_OPTIONAL', type: 'TYPE_MESSAGE', typeName: `.${PKG}.OrderId`, inOneof: false, line: 7 },
          ],
        },
      ],
      enums: [],
    }],
  };
  const result = planAddEntity(modelOf(source), source, 'Customer', NS);
  assert.deepEqual(result, {
    plan: { kind: 'add-entity', file: 'proto/shop/orders/v1/orders.proto', createFile: true, packageName: PKG, entityName: 'Customer' },
  });
});

test('план add-entity: пакетов несколько — файл модели создаётся с пакетом записи', () => {
  // Сценарий «Пакетов несколько»: модуль содержит пакеты других моделей
  // проекта в пространстве имён проекта — файл модели записи создаётся,
  // прочие пакеты не меняются.
  const source: ModelSource = {
    files: [
      {
        name: 'shop/orders/v1/order.proto', package: PKG,
        messages: [
          {
            name: 'OrderId', fullName: `${PKG}.OrderId`, line: 3,
            fields: [{ name: 'value', number: 1, label: 'LABEL_OPTIONAL', type: 'TYPE_STRING', inOneof: false, line: 4 }],
          },
          {
            name: 'Order', fullName: `${PKG}.Order`, line: 6,
            fields: [
              { name: 'id', number: 1, label: 'LABEL_OPTIONAL', type: 'TYPE_MESSAGE', typeName: `.${PKG}.OrderId`, inOneof: false, line: 7 },
            ],
          },
        ],
        enums: [],
      },
      { name: 'shop/customers/v1/customers.proto', package: 'shop.customers.v1', messages: [], enums: [] },
    ],
  };
  const result = planAddEntity(modelOf(source), source, 'Invoice', NS);
  assert.deepEqual(result, {
    plan: { kind: 'add-entity', file: 'proto/shop/orders/v1/orders.proto', createFile: true, packageName: PKG, entityName: 'Invoice' },
  });
});

test('план add-entity: пакет вне пространства имён проекта — отказ', () => {
  // Сценарий «Пакет вне пространства имён»: файлы объявляют forge.experience,
  // запись — проект shop — отказ называет чужой пакет и пространство имён
  // проекта.
  const source: ModelSource = {
    files: [
      {
        name: 'forge/experience/model.proto', package: 'forge.experience',
        messages: [], enums: [],
      },
    ],
  };

  const refused = planAddEntity(modelOf(source), source, 'Customer', NS);
  assert.ok('violations' in refused);
  assert.match(refused.violations.join('; '), /forge\.experience вне пространства имён проекта shop/);
});

test('план add-entity: Сущность второй модели проекта — файл второй модели, user.proto не тронут', () => {
  // Сценарий «Сущность второй модели проекта»: модуль содержит
  // proto/experience/user/v1/user.proto, запись называет проект experience
  // и модель achievement-case — Сущность AchievementCase записывается
  // в файл второй модели с её пакетом.
  const userPkg = 'experience.user.v1';
  const source: ModelSource = {
    files: [
      {
        name: 'experience/user/v1/user.proto', package: userPkg,
        messages: [
          {
            name: 'UserId', fullName: `${userPkg}.UserId`, line: 3,
            fields: [{ name: 'value', number: 1, label: 'LABEL_OPTIONAL', type: 'TYPE_STRING', inOneof: false, line: 4 }],
          },
          {
            name: 'User', fullName: `${userPkg}.User`, line: 6,
            fields: [
              { name: 'id', number: 1, label: 'LABEL_OPTIONAL', type: 'TYPE_MESSAGE', typeName: `.${userPkg}.UserId`, inOneof: false, line: 7 },
            ],
          },
        ],
        enums: [],
      },
    ],
  };
  const ns = ModuleNamespace.from('experience', 'achievement-case');
  const result = planAddEntity(modelOf(source), source, 'AchievementCase', ns);
  assert.deepEqual(result, {
    plan: {
      kind: 'add-entity',
      file: 'proto/experience/achievement_case/v1/achievement_case.proto',
      createFile: true,
      packageName: 'experience.achievement_case.v1',
      entityName: 'AchievementCase',
    },
  });
});

test('план add-attribute: следующий номер и обозначения типов', () => {
  const source = trainingSource();
  const model = modelOf(source);

  const scalar = planAddAttribute(model, source, 'Customer', 'birth_date', 'string', false);
  assert.deepEqual(scalar, {
    plan: {
      kind: 'add-attribute', file: 'proto/shop/orders/v1/orders.proto', entityName: 'Customer',
      attributeName: 'birth_date', attributeType: { kind: 'scalar', scalar: 'string' },
      optional: false, number: 4,
    },
  });

  const optional = planAddAttribute(model, source, 'Customer', 'vip', 'bool', true);
  assert.ok('plan' in optional);
  assert.equal(optional.plan.optional, true);
  assert.equal(optional.plan.number, 4);

  const timestamp = planAddAttribute(model, source, 'Order', 'created_at', 'Timestamp', false);
  assert.ok('plan' in timestamp);
  assert.deepEqual(timestamp.plan.attributeType, { kind: 'timestamp' });
  assert.equal(timestamp.plan.number, 3);

  const date = planAddAttribute(model, source, 'Customer', 'since', 'Date', false);
  assert.ok('plan' in date);
  assert.deepEqual(date.plan.attributeType, { kind: 'date' });

  const enumType = planAddAttribute(model, source, 'Order', 'status', 'OrderStatus', false);
  assert.ok('plan' in enumType);
  assert.deepEqual(enumType.plan.attributeType, { kind: 'enum', enumFullName: `${PKG}.OrderStatus` });

  const reference = planAddAttribute(model, source, 'Order', 'buyer', 'Customer', false);
  assert.ok('plan' in reference);
  assert.deepEqual(reference.plan.attributeType, { kind: 'identifier', idMessageFullName: `${PKG}.CustomerId` });
});

test('план add-attribute: отказы по имени, занятости, Сущности и типу', () => {
  const source = trainingSource();
  const model = modelOf(source);

  // Сценарий «Отказ по аргументам»: Сущности нет.
  const noEntity = planAddAttribute(model, source, 'Unknown', 'name', 'string', false);
  assert.ok('violations' in noEntity);
  assert.match(noEntity.violations.join('; '), /Сущности Unknown нет/);

  // Сценарий «Имя занято»: имя повторяет Атрибут Сущности.
  const occupied = planAddAttribute(model, source, 'Customer', 'name', 'string', false);
  assert.ok('violations' in occupied);
  assert.match(occupied.violations.join('; '), /уже есть в Сущности/);

  // Сценарий «Имя идентификатора»: id занят полем идентификатора.
  const idName = planAddAttribute(model, source, 'Customer', 'id', 'string', false);
  assert.ok('violations' in idName);
  assert.match(idName.violations.join('; '), /уже есть в Сущности/);

  // Сценарий «Тип вне словаря»: uint32.
  const badType = planAddAttribute(model, source, 'Customer', 'count', 'uint32', false);
  assert.ok('violations' in badType);
  assert.match(badType.violations.join('; '), /тип вне словаря: uint32/);

  const camel = planAddAttribute(model, source, 'Customer', 'firstName', 'string', false);
  assert.ok('violations' in camel);
  assert.match(camel.violations.join('; '), /snake_case/);
});

test('план add-enum: нулевое значение, префикс и номера с единицы', () => {
  const source = trainingSource();
  const result = planAddEnum(modelOf(source), source, 'PaymentKind', ['CARD', 'CASH'], NS);
  assert.deepEqual(result, {
    plan: {
      kind: 'add-enum', file: 'proto/shop/orders/v1/orders.proto', createFile: false,
      enumName: 'PaymentKind',
      values: [
        { name: 'PAYMENT_KIND_UNSPECIFIED', number: 0 },
        { name: 'PAYMENT_KIND_CARD', number: 1 },
        { name: 'PAYMENT_KIND_CASH', number: 2 },
      ],
    },
  });
});

test('план add-enum: занятость, префикс в значении и повтор значения', () => {
  const source = trainingSource();
  const model = modelOf(source);

  const occupied = planAddEnum(model, source, 'OrderStatus', ['NEW'], NS);
  assert.ok('violations' in occupied);
  assert.match(occupied.violations.join('; '), /занято перечислением/);
  const occupiedByMessage = planAddEnum(model, source, 'Customer', ['NEW'], NS);
  assert.ok('violations' in occupiedByMessage);
  assert.match(occupiedByMessage.violations.join('; '), /занято сообщением/);

  // Сценарий «Значение с префиксом»: ORDER_STATUS_NEW — префикс добавляет Инструмент.
  const prefixed = planAddEnum(model, source, 'OrderStatus2', ['ORDER_STATUS2_NEW'], NS);
  assert.ok('violations' in prefixed);
  assert.match(prefixed.violations.join('; '), /префикс ORDER_STATUS2_ добавляет Инструмент/);

  const duplicate = planAddEnum(model, source, 'PaymentKind', ['CARD', 'CARD'], NS);
  assert.ok('violations' in duplicate);
  assert.match(duplicate.violations.join('; '), /передано дважды/);
});

test('план add-enum-value: следующий номер и отказы', () => {
  const source = trainingSource();
  const model = modelOf(source);

  const result = planAddEnumValue(model, source, 'OrderStatus', 'CANCELLED');
  assert.deepEqual(result, {
    plan: {
      kind: 'add-enum-value', file: 'proto/shop/orders/v1/orders.proto', enumName: 'OrderStatus',
      valueName: 'ORDER_STATUS_CANCELLED', number: 3,
    },
  });

  // Сценарий «Перечисления нет».
  const noEnum = planAddEnumValue(model, source, 'Unknown', 'NEW');
  assert.ok('violations' in noEnum);
  assert.match(noEnum.violations.join('; '), /перечисления Unknown нет/);

  // Сценарий «Значение занято».
  const occupied = planAddEnumValue(model, source, 'OrderStatus', 'NEW');
  assert.ok('violations' in occupied);
  assert.match(occupied.violations.join('; '), /ORDER_STATUS_NEW уже есть/);

  const prefixed = planAddEnumValue(model, source, 'OrderStatus', 'ORDER_STATUS_NEW');
  assert.ok('violations' in prefixed);
  assert.match(prefixed.violations.join('; '), /префикс ORDER_STATUS_ добавляет Инструмент/);
});

// Задача 1.3 изменения project-model: сборка дерева Модели проекта из
// разобранного модуля — состав дерева, пути, поиск по пути и обход, имя
// модели из сегмента пакета с дефисами, отказ по Сущности без идентификатора
// и по файлу с чужим пакетом. Чистый код Домена, buf не нужен.

import test from 'node:test';
import assert from 'node:assert/strict';
import { buildProjectModel } from '../../src/data-model/index.ts';
import type {
  AttributeNode,
  EntityNode,
  EnumNode,
  EnumValueNode,
  ModelNode,
  ProjectModel,
} from '../../src/data-model/index.ts';
import type {
  ModelSource,
  SourceEnum,
  SourceField,
  SourceFile,
  SourceMessage,
} from '../../src/data-model/index.ts';

const PROJECT = 'shop';
const ORDER_FILE = 'proto/shop/order/v1/order.proto';
const CATEGORY_FILE = 'proto/shop/category/v1/category.proto';
const MANIFEST_SHA = 'a'.repeat(64);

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

function idMessage(pkg: string, entity: string): SourceMessage {
  return {
    name: `${entity}Id`,
    fullName: `${pkg}.${entity}Id`,
    fields: [field('value')],
    line: 4,
  };
}

function entityMessage(pkg: string, name: string, extra: SourceField[], line = 8): SourceMessage {
  return {
    name,
    fullName: `${pkg}.${name}`,
    line,
    fields: [
      field('id', { number: 1, type: 'TYPE_MESSAGE', typeName: `.${pkg}.${name}Id`, line }),
      ...extra,
    ],
  };
}

function orderStatus(pkg: string): SourceEnum {
  return {
    name: 'OrderStatus',
    fullName: `${pkg}.OrderStatus`,
    line: 3,
    values: [
      { name: 'ORDER_STATUS_UNSPECIFIED', number: 0 },
      { name: 'NEW', number: 1 },
      { name: 'PAID', number: 2 },
    ],
  };
}

/** Модуль учебного проекта: модели order и category. */
function trainingModule(): ModelSource {
  const orderPkg = 'shop.order.v1';
  const order: SourceFile = {
    name: ORDER_FILE,
    package: orderPkg,
    messages: [
      idMessage(orderPkg, 'Order'),
      idMessage(orderPkg, 'Customer'),
      entityMessage(orderPkg, 'Customer', [field('name', { number: 2, line: 15 })], 12),
      entityMessage(orderPkg, 'Order', [
        field('customer_id', { number: 2, type: 'TYPE_MESSAGE', typeName: `.${orderPkg}.CustomerId`, line: 22 }),
        field('status', { number: 3, type: 'TYPE_ENUM', typeName: `.${orderPkg}.OrderStatus`, line: 23 }),
      ], 18),
    ],
    enums: [orderStatus(orderPkg)],
  };
  const categoryPkg = 'shop.category.v1';
  const category: SourceFile = {
    name: CATEGORY_FILE,
    package: categoryPkg,
    messages: [
      idMessage(categoryPkg, 'Category'),
      entityMessage(categoryPkg, 'Category', [field('title', { number: 2, line: 11 })], 8),
    ],
    enums: [],
  };
  return { files: [order, category] };
}

function build(source: ModelSource): ProjectModel {
  const result = buildProjectModel(PROJECT, MANIFEST_SHA, source);
  assert.equal(result.violations.length, 0);
  assert.ok(result.projectModel !== null);
  return result.projectModel;
}

test('состав дерева: проект с двумя моделями', () => {
  const tree = build(trainingModule());
  assert.equal(tree.kind, 'project');
  assert.equal(tree.name, PROJECT);
  assert.equal(tree.path, PROJECT);
  assert.equal(tree.parent, null);
  assert.equal(tree.manifestSha256, MANIFEST_SHA);
  // Модели перечислены по имени.
  assert.deepEqual(tree.models.map((model) => model.name), ['category', 'order']);
  const order = tree.models.find((model) => model.name === 'order') as ModelNode;
  assert.equal(order.packageName, 'shop.order.v1');
  assert.deepEqual(order.files, [ORDER_FILE]);
  assert.equal(order.parent, tree);
});

test('состав дерева: Сущность и её Атрибуты в порядке модуля', () => {
  const tree = build(trainingModule());
  const order = tree.models.find((model) => model.name === 'order') as ModelNode;
  const orderEntity = order.children.find((child) => child.name === 'Order') as EntityNode;
  assert.equal(orderEntity.kind, 'entity');
  assert.equal(orderEntity.file, ORDER_FILE);
  // Атрибуты идут в порядке модуля, id — первым.
  assert.deepEqual(orderEntity.children.map((child) => child.name), ['id', 'customer_id', 'status']);
  const status = tree.find('shop/order/Order/status') as AttributeNode;
  assert.equal(status.kind, 'attribute');
  assert.deepEqual(status.type, { kind: 'enum', enumFullName: 'shop.order.v1.OrderStatus' });
  assert.equal(status.optional, false);
  assert.equal(status.number, 3);
  assert.equal(status.parent, orderEntity);
  const id = orderEntity.children[0] as AttributeNode;
  assert.deepEqual(id.type, { kind: 'identifier', idMessageFullName: 'shop.order.v1.OrderId' });
  assert.equal(id.number, 1);
});

test('состав дерева: перечисление без нулевого значения', () => {
  const tree = build(trainingModule());
  const enumNode = tree.find('shop/order/OrderStatus') as EnumNode;
  assert.equal(enumNode.kind, 'enum');
  assert.equal(enumNode.file, ORDER_FILE);
  assert.deepEqual(
    enumNode.children.map((child) => `${child.name}:${(child as EnumValueNode).number}`),
    ['NEW:1', 'PAID:2'],
  );
});

test('поиск по пути и лист без детей', () => {
  const tree = build(trainingModule());
  const found = tree.find('shop/category/Category/title');
  assert.ok(found !== null);
  assert.equal(found.kind, 'attribute');
  assert.deepEqual(found.children, []);
  assert.equal(tree.find('shop/order/Nope'), null);
  assert.equal(tree.find('shop/order/Order/status/extra'), null);
});

test('обход всего дерева: каждый узел по одному разу', () => {
  const tree = build(trainingModule());
  const walked = tree.walk();
  const paths = walked.map((node) => node.path);
  assert.equal(new Set(paths).size, paths.length);
  // проект + 2 модели + 3 Сущности + 7 Атрибутов + перечисление + 2 значения.
  assert.equal(paths.length, 16);
  // Родитель раньше детей: корень первый, модель раньше своих Сущностей.
  assert.equal(paths[0], 'shop');
  assert.ok(paths.indexOf('shop/order') < paths.indexOf('shop/order/Order'));
});

test('имя модели — сегмент пакета с дефисами', () => {
  const pkg = 'shop.order_item.v1';
  const file: SourceFile = {
    name: 'proto/shop/order_item/v1/order_item.proto',
    package: pkg,
    messages: [idMessage(pkg, 'OrderItem'), entityMessage(pkg, 'OrderItem', [])],
    enums: [],
  };
  const tree = build({ files: [file] });
  assert.deepEqual(tree.models.map((model) => model.name), ['order-item']);
  assert.equal(tree.models[0].packageName, pkg);
  assert.ok(tree.find('shop/order-item/OrderItem/id') !== null);
});

test('отказ: Сущность без идентификатора — дерево не строится', () => {
  const pkg = 'shop.order.v1';
  const broken: SourceFile = {
    name: ORDER_FILE,
    package: pkg,
    messages: [
      entityMessage(pkg, 'Order', [field('status', { number: 1, type: 'TYPE_ENUM', typeName: `.${pkg}.OrderStatus` })]),
    ],
    enums: [orderStatus(pkg)],
  };
  const result = buildProjectModel(PROJECT, MANIFEST_SHA, { files: [broken] });
  assert.equal(result.projectModel, null);
  const violation = result.violations.find((item) => item.message.includes('без идентификатора'));
  assert.ok(violation !== undefined);
  assert.equal(violation.file, ORDER_FILE);
  assert.equal(violation.line, 8);
});

test('отказ: файл с пакетом вне пространства имён проекта', () => {
  const foreign: SourceFile = {
    name: 'proto/foreign/example.proto',
    package: 'forge.example',
    messages: [],
    enums: [],
  };
  const result = buildProjectModel(PROJECT, MANIFEST_SHA, { files: [...trainingModule().files, foreign] });
  assert.equal(result.projectModel, null);
  const violation = result.violations.find((item) => item.file === 'proto/foreign/example.proto');
  assert.ok(violation !== undefined);
  assert.ok(violation.message.includes('вне пространства имён проекта shop'));
});

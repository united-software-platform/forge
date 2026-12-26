// Задачи 2.1–3.2 изменения project-model-actions: действия над деревом
// Модели проекта одним интерфейсом — add, remove, change — Создание модели,
// Редактирование и Удаление; допустимость дерева правилами формата,
// висячие ссылки, защищённые узлы; состояния узлов относительно загруженного
// дерева и перечень изменений; номера без повторного использования. Чистый
// код Домена, buf не нужен.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildProjectModel, walkProjectNode } from '../../src/data-model/index.ts';
import type {
  AttributeNode,
  EntityNode,
  EnumNode,
  ModelNode,
  ProjectModel,
  ProjectModelActionResult,
  SourceEnum,
  SourceField,
  SourceFile,
  SourceMessage,
} from '../../src/data-model/index.ts';

const PROJECT = 'shop';
const ORDER_FILE = 'proto/shop/order/v1/order.proto';
const CATEGORY_FILE = 'proto/shop/category/v1/category.proto';
const MANIFEST_SHA = 'b'.repeat(64);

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
  return { name: `${entity}Id`, fullName: `${pkg}.${entity}Id`, fields: [field('value')], line: 4 };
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

/** Модуль учебного проекта: модели order (Order, Customer, OrderStatus)
 *  и category (Category). */
function trainingSource(singleModel = false): SourceFile[] {
  const orderPkg = 'shop.order.v1';
  const order: SourceFile = {
    name: ORDER_FILE,
    package: orderPkg,
    messages: [
      idMessage(orderPkg, 'Order'),
      idMessage(orderPkg, 'Customer'),
      {
        name: 'Customer',
        fullName: `${orderPkg}.Customer`,
        line: 12,
        fields: [
          field('id', { number: 1, type: 'TYPE_MESSAGE', typeName: `.${orderPkg}.CustomerId`, line: 12 }),
          field('name', { number: 2, line: 13 }),
        ],
      },
      {
        name: 'Order',
        fullName: `${orderPkg}.Order`,
        line: 18,
        fields: [
          field('id', { number: 1, type: 'TYPE_MESSAGE', typeName: `.${orderPkg}.OrderId`, line: 18 }),
          field('customer_id', { number: 2, type: 'TYPE_MESSAGE', typeName: `.${orderPkg}.CustomerId`, line: 19 }),
          field('status', { number: 3, type: 'TYPE_ENUM', typeName: `.${orderPkg}.OrderStatus`, line: 20 }),
        ],
      },
    ],
    enums: [orderStatus(orderPkg)],
  };
  if (singleModel) {
    return [order];
  }
  const categoryPkg = 'shop.category.v1';
  const category: SourceFile = {
    name: CATEGORY_FILE,
    package: categoryPkg,
    messages: [
      idMessage(categoryPkg, 'Category'),
      {
        name: 'Category',
        fullName: `${categoryPkg}.Category`,
        line: 6,
        fields: [
          field('id', { number: 1, type: 'TYPE_MESSAGE', typeName: `.${categoryPkg}.CategoryId`, line: 6 }),
          field('title', { number: 2, line: 7 }),
        ],
      },
    ],
    enums: [],
  };
  return [order, category];
}

function buildTree(files: readonly SourceFile[] = trainingSource()): ProjectModel {
  const result = buildProjectModel(PROJECT, MANIFEST_SHA, { files });
  assert.equal(result.violations.length, 0);
  assert.ok(result.projectModel !== null);
  return result.projectModel;
}

/** Модуль одной модели с Сущностью OrderItem: поля 1, 2, 3 — для сценариев
 *  изменения Атрибута, существовавшего при загрузке. */
function quantitySource(): readonly SourceFile[] {
  const pkg = 'shop.order.v1';
  return [
    {
      name: ORDER_FILE,
      package: pkg,
      messages: [
        idMessage(pkg, 'OrderItem'),
        {
          name: 'OrderItem',
          fullName: `${pkg}.OrderItem`,
          line: 8,
          fields: [
            field('id', { number: 1, type: 'TYPE_MESSAGE', typeName: `.${pkg}.OrderItemId`, line: 8 }),
            field('title', { number: 2, line: 9 }),
            field('quantity', { number: 3, line: 10, type: 'TYPE_INT32' }),
          ],
        },
      ],
      enums: [],
    },
  ];
}

/** Действие обязано пройти; новое дерево — результат. */
function applied(result: ProjectModelActionResult): ProjectModel {
  assert.equal(result.ok, true, JSON.stringify(result.ok ? {} : result.violations));
  return result.projectModel;
}

/** Действие обязало отказать с сообщением, содержащим образец. */
function refusedWith(result: ProjectModelActionResult, path: string, messagePattern: RegExp): void {
  assert.equal(result.ok, false);
  assert.ok(!result.ok);
  assert.equal(result.violations[0].path, path);
  assert.match(result.violations[0].message, messagePattern);
}

/** Снимок дерева — виды, пути, имена и значения узлов; равенство снимков
 *  до и после отказа означает «дерево прежнее». */
function snapshot(tree: ProjectModel): string {
  return JSON.stringify(
    tree.walk().map((node) => ({
      kind: node.kind,
      path: node.path,
      state: node.state,
      ...(node.kind === 'attribute' ? { type: node.type, optional: node.optional, number: node.number } : {}),
      ...(node.kind === 'enum-value' ? { number: node.number } : {}),
      ...(node.kind === 'model' ? { packageName: node.packageName, files: node.files } : {}),
      ...(node.kind === 'entity' || node.kind === 'enum' ? { file: node.file } : {}),
    })),
  );
}

// -- 2.1 Один интерфейс действий ---------------------------------------------

test('действия: добавление ребёнка узлу', () => {
  const tree = buildTree();
  const next = applied(tree.add('shop/order', { kind: 'entity', name: 'Shipment' }));
  const shipment = next.find('shop/order/Shipment');
  assert.ok(shipment !== null);
  assert.equal(shipment.kind, 'entity');
  // Исходное дерево не тронуто: действия возвращают новое дерево.
  assert.equal(tree.find('shop/order/Shipment'), null);
});

test('действия: удаление узла по пути', () => {
  const tree = buildTree();
  const next = applied(tree.remove('shop/order/Order/status'));
  assert.equal(next.find('shop/order/Order/status'), null);
  assert.ok(next.find('shop/order/Order/customer_id') !== null);
});

test('действия: изменение узла по пути', () => {
  const tree = buildTree();
  const withNote = applied(tree.add('shop/order/Order', { kind: 'attribute', name: 'note', type: 'string', optional: true }));
  const next = applied(withNote.change('shop/order/Order/note', { type: 'int64' }));
  const note = next.find('shop/order/Order/note');
  assert.ok(note !== null && note.kind === 'attribute');
  assert.deepEqual(note.type, { kind: 'scalar', scalar: 'int64' });
  assert.equal(note.number, 4); // номер прежний — 4 (после id, customer_id, status)
});

test('действия: защищённые узлы — корень и Атрибут id', () => {
  const tree = buildTree();
  refusedWith(tree.remove('shop'), 'shop', /корень проекта защищён/);
  refusedWith(tree.remove('shop/order/Order/id'), 'shop/order/Order/id', /Атрибут id защищён от удаления/);
  refusedWith(tree.change('shop/order/Order/id', { type: 'string' }), 'shop/order/Order/id', /защищён от изменения/);
  assert.deepEqual(snapshot(buildTree()), snapshot(tree));
});

test('действия только в памяти: файлы рабочего каталога не изменены', async () => {
  const workDir = await mkdtemp(join(tmpdir(), 'forge-actions-'));
  try {
    const marker = join(workDir, 'proto', 'shop', 'order', 'v1', 'order.proto');
    await mkdir(join(marker, '..'), { recursive: true });
    await writeFile(marker, '// учебный модуль\n');
    const tree = buildTree();
    applied(tree.add('shop/order', { kind: 'entity', name: 'Shipment' }));
    applied(tree.remove('shop/category/Category/title'));
    applied(tree.change('shop/order/Order/status', { optional: true }));
    assert.equal(await readFile(marker, 'utf8'), '// учебный модуль\n');
  } finally {
    await import('node:fs/promises').then((fs) => fs.rm(workDir, { recursive: true, force: true }));
  }
});

// -- 2.2 Создание модели ------------------------------------------------------

test('создание модели: новая модель с пакетом и пустым составом', () => {
  const tree = buildTree();
  const next = applied(tree.add('shop', { kind: 'model', name: 'customer' }));
  const customer = next.models.find((model) => model.name === 'customer') as ModelNode;
  assert.equal(customer.packageName, 'shop.customer.v1');
  assert.deepEqual(customer.files, ['proto/shop/customer/v1/customer.proto']);
  assert.deepEqual(customer.children, []);
});

test('создание модели: имя занято — отказ', () => {
  const tree = buildTree();
  refusedWith(tree.add('shop', { kind: 'model', name: 'order' }), 'shop/order', /имя занято моделью проекта/);
  assert.equal(tree.models.length, 2);
});

test('создание модели: имя вне правила — отказ с правилом имени', () => {
  const tree = buildTree();
  refusedWith(tree.add('shop', { kind: 'model', name: 'Shop Orders' }), 'shop/Shop Orders', /имя модели вне правила/);
});

// -- 2.3 Редактирование — добавление ------------------------------------------

test('редактирование: новая Сущность с идентификатором', () => {
  const tree = buildTree();
  const next = applied(tree.add('shop/order', { kind: 'entity', name: 'Shipment' }));
  const shipment = next.find('shop/order/Shipment') as EntityNode;
  assert.equal(shipment.children.length, 1);
  const id = shipment.children[0];
  assert.equal(id.name, 'id');
  assert.equal(id.number, 1);
  assert.deepEqual(id.type, { kind: 'identifier', idMessageFullName: 'shop.order.v1.ShipmentId' });
});

test('редактирование: новый Атрибут с номером и необязательностью', () => {
  const tree = buildTree();
  const next = applied(tree.add('shop/order/Order', { kind: 'attribute', name: 'note', type: 'string', optional: true }));
  const note = next.find('shop/order/Order/note') as AttributeNode;
  assert.equal(note.number, 4);
  assert.deepEqual(note.type, { kind: 'scalar', scalar: 'string' });
  assert.equal(note.optional, true);
});

test('редактирование: новый Атрибут со ссылкой на Сущность той же модели', () => {
  const tree = buildTree();
  const next = applied(tree.add('shop/order/Order', { kind: 'attribute', name: 'manager', type: 'Customer' }));
  const manager = next.find('shop/order/Order/manager') as AttributeNode;
  assert.deepEqual(manager.type, { kind: 'identifier', idMessageFullName: 'shop.order.v1.CustomerId' });
});

test('редактирование: ссылка на Сущность другой модели — отказ', () => {
  const tree = buildTree();
  refusedWith(
    tree.add('shop/category/Category', { kind: 'attribute', name: 'order', type: 'Order' }),
    'shop/category/Category/order',
    /тип Order лежит в другом пакете/,
  );
});

test('редактирование: новое перечисление со значениями с 1 и новое значение', () => {
  const tree = buildTree();
  const withEnum = applied(tree.add('shop/order', { kind: 'enum', name: 'PaymentMethod', values: ['CARD', 'CASH'] }));
  const paymentMethod = withEnum.find('shop/order/PaymentMethod') as EnumNode;
  assert.deepEqual(
    paymentMethod.children.map((value) => [value.name, value.number]),
    [['CARD', 1], ['CASH', 2]],
  );
  const withValue = applied(withEnum.add('shop/order/PaymentMethod', { kind: 'enum-value', name: 'CREDIT' }));
  assert.deepEqual(
    (withValue.find('shop/order/PaymentMethod') as EnumNode).children.map((value) => value.number),
    [1, 2, 3],
  );
  // Значение существующего перечисления — номер на единицу больше наибольшего.
  const withStatus = applied(withValue.add('shop/order/OrderStatus', { kind: 'enum-value', name: 'REFUNDED' }));
  const status = withStatus.find('shop/order/OrderStatus') as EnumNode;
  const refunded = status.children.find((value) => value.name === 'REFUNDED');
  assert.equal(refunded?.number, 3);
});

// -- 2.4 Редактирование — изменение Атрибута ----------------------------------

test('изменение Атрибута: тип и обязательность, номер прежний', () => {
  const tree = buildTree();
  const withQuantity = applied(tree.add('shop/order/Order', { kind: 'attribute', name: 'quantity', type: 'int32' }));
  const quantity = withQuantity.find('shop/order/Order/quantity') as AttributeNode;
  assert.equal(quantity.number, 4);
  const next = applied(withQuantity.change('shop/order/Order/quantity', { type: 'int64', optional: true }));
  const changed = next.find('shop/order/Order/quantity') as AttributeNode;
  assert.deepEqual(changed.type, { kind: 'scalar', scalar: 'int64' });
  assert.equal(changed.optional, true);
  assert.equal(changed.number, 4);
});

test('изменение Атрибута: идентификатор защищён', () => {
  const tree = buildTree();
  refusedWith(tree.change('shop/order/Order/id', { type: 'string' }), 'shop/order/Order/id', /защищён/);
  const id = tree.find('shop/order/Order/id') as AttributeNode;
  assert.deepEqual(id.type, { kind: 'identifier', idMessageFullName: 'shop.order.v1.OrderId' });
});

// -- 2.5 Удаление --------------------------------------------------------------

test('удаление: модель со всем составом', () => {
  const tree = buildTree();
  const next = applied(tree.remove('shop/category'));
  assert.equal(next.find('shop/category'), null);
  assert.equal(next.find('shop/category/Category'), null);
  assert.ok(next.find('shop/order/Order') !== null);
  assert.deepEqual(next.models.map((model) => model.name), ['order']);
});

test('удаление: Сущность с Атрибутами и отдельный Атрибут', () => {
  const tree = buildTree();
  const withoutEntity = applied(tree.remove('shop/category/Category'));
  assert.equal(withoutEntity.find('shop/category/Category'), null);
  assert.equal(withoutEntity.find('shop/category/Category/title'), null);

  const withoutAttribute = applied(tree.remove('shop/order/Order/status'));
  const order = withoutAttribute.find('shop/order/Order') as EntityNode;
  assert.deepEqual(order.children.map((attribute) => attribute.name), ['id', 'customer_id']);
});

test('удаление: значение перечисления, затем само перечисление', () => {
  const tree = buildTree();
  const withEnum = applied(tree.add('shop/order', { kind: 'enum', name: 'PaymentMethod', values: ['CARD', 'CASH'] }));
  const withoutValue = applied(withEnum.remove('shop/order/PaymentMethod/CASH'));
  const paymentMethod = withoutValue.find('shop/order/PaymentMethod') as EnumNode;
  assert.deepEqual(paymentMethod.children.map((value) => value.name), ['CARD']);
  const withoutEnum = applied(withoutValue.remove('shop/order/PaymentMethod'));
  assert.equal(withoutEnum.find('shop/order/PaymentMethod'), null);
});

test('удаление: Сущность под ссылкой — отказ с именем ссылающегося Атрибута', () => {
  const tree = buildTree();
  refusedWith(tree.remove('shop/order/Customer'), 'shop/order/Customer', /висячую ссылку: Order\.customer_id/);
});

test('удаление: перечисление под ссылкой — отказ', () => {
  const tree = buildTree();
  refusedWith(tree.remove('shop/order/OrderStatus'), 'shop/order/OrderStatus', /висячую ссылку: Order\.status/);
});

test('удаление: последняя модель проекта защищена', () => {
  const tree = buildTree(trainingSource(true));
  refusedWith(tree.remove('shop/order'), 'shop/order', /последняя модель проекта защищена/);
  assert.equal(tree.models.length, 1);
});

// -- 2.6 Действие оставляет дерево допустимым ---------------------------------

test('допустимость: имя вне правила — отказ, дерево прежнее', () => {
  const tree = buildTree();
  const before = snapshot(tree);
  refusedWith(
    tree.add('shop/order/Order', { kind: 'attribute', name: 'firstName', type: 'string' }),
    'shop/order/Order/firstName',
    /вне правила snake_case/,
  );
  assert.equal(snapshot(tree), before);
});

test('допустимость: имя занято в другой модели — нарушение называет оба объявления', () => {
  const tree = buildTree();
  const result = tree.add('shop/category', { kind: 'entity', name: 'Order' });
  assert.ok(!result.ok);
  const message = result.violations.map((violation) => violation.message).join('; ');
  assert.match(message, /имя элемента схемы Order занято/);
  assert.match(message, /shop\/order\/Order/);
  assert.match(message, /shop\/category\/Order/);
});

test('допустимость: тип вне словаря — отказ, назвав тип', () => {
  const tree = buildTree();
  refusedWith(
    tree.add('shop/order/Order', { kind: 'attribute', name: 'count', type: 'uint32' }),
    'shop/order/Order/count',
    /тип вне словаря: uint32/,
  );
});

test('допустимость: пути нет — отказ, назвав путь', () => {
  const tree = buildTree();
  refusedWith(
    tree.add('shop/missing/Order', { kind: 'attribute', name: 'note', type: 'string' }),
    'shop/missing/Order',
    /пути нет в дереве Модели проекта: shop\/missing\/Order/,
  );
  refusedWith(tree.remove('shop/missing'), 'shop/missing', /пути нет/);
  refusedWith(tree.change('shop/order/Missing/x', { type: 'string' }), 'shop/order/Missing/x', /пути нет/);
});

// -- 3.1 Состояния узлов --------------------------------------------------------

test('состояния: добавленный узел и его дети', () => {
  const tree = buildTree();
  const next = applied(tree.add('shop/order', { kind: 'entity', name: 'Shipment' }));
  const shipment = next.find('shop/order/Shipment') as EntityNode;
  assert.equal(shipment.state, 'added');
  assert.equal(shipment.children[0].state, 'added'); // Атрибут id
});

test('состояния: удалённый узел с прежним составом', () => {
  const tree = buildTree();
  const next = applied(tree.remove('shop/order'));
  assert.equal(next.removedNodes.length, 1);
  const removedModel = next.removedNodes[0];
  assert.equal(removedModel.state, 'removed');
  const states = walkProjectNode(removedModel).map((node) => [node.path, node.state] as const);
  // Модель и каждый её узел — «удалён», состав прежний.
  for (const [path, state] of states) {
    assert.equal(state, 'removed', path);
  }
  assert.ok(states.some(([path]) => path === 'shop/order/Order'));
  assert.ok(states.some(([path]) => path === 'shop/order/Order/status'));
});

test('состояния: изменённый Атрибут с прежним значением', () => {
  // Изменяется Атрибут, существовавший при загрузке, — сравнение идёт
  // с загруженным деревом.
  const tree = buildTree(quantitySource());
  const next = applied(tree.change('shop/order/OrderItem/quantity', { type: 'int64' }));
  const quantity = next.find('shop/order/OrderItem/quantity') as AttributeNode;
  assert.equal(quantity.state, 'changed');
  assert.deepEqual(quantity.previous?.type, { kind: 'scalar', scalar: 'int32' });
  assert.deepEqual(quantity.type, { kind: 'scalar', scalar: 'int64' });
});

test('состояния: прочие узлы без изменений', () => {
  const tree = buildTree();
  const next = applied(tree.add('shop/order', { kind: 'entity', name: 'Shipment' }));
  for (const node of next.walk()) {
    if (node.state === 'added') {
      continue;
    }
    assert.equal(node.state, 'unchanged', node.path);
  }
});

// -- 3.2 Перечень изменений ------------------------------------------------------

test('перечень: удалённая модель и добавленный Атрибут — порядок и области', () => {
  const tree = buildTree();
  const withStatus = applied(tree.add('shop/category/Category', { kind: 'attribute', name: 'status', type: 'string' }));
  const next = applied(withStatus.remove('shop/order'));
  const entries = next.changes();
  // Порядок — по имени модели, затем по пути: category раньше order.
  const modelEntry = entries.find((entry) => entry.path === 'shop/order' && entry.elementType === 'модель');
  assert.ok(modelEntry !== undefined);
  assert.equal(modelEntry.model, 'order');
  assert.equal(modelEntry.scope, 'модель');
  assert.equal(modelEntry.action, 'удалено');
  assert.equal(modelEntry.name, 'order');
  const fieldEntry = entries.find((entry) => entry.path === 'shop/category/Category/status');
  assert.ok(fieldEntry !== undefined);
  assert.equal(fieldEntry.model, 'category');
  assert.equal(fieldEntry.scope, 'состав модели');
  assert.equal(fieldEntry.elementType, 'поле');
  assert.equal(fieldEntry.action, 'добавлено');
  assert.ok(entries.indexOf(fieldEntry) < entries.indexOf(modelEntry), 'порядок по имени модели');
  // Состав удалённой модели — записями об удалении каждого узла.
  assert.ok(entries.some((entry) => entry.path === 'shop/order/Order' && entry.action === 'удалено'));
  assert.ok(entries.some((entry) => entry.path === 'shop/order/Order/status' && entry.action === 'удалено'));
});

test('перечень: изменённый Атрибут с прежним и новым значением', () => {
  const tree = buildTree(quantitySource());
  const next = applied(tree.change('shop/order/OrderItem/quantity', { type: 'int64' }));
  const entries = next.changes();
  const quantityEntry = entries.find((entry) => entry.path === 'shop/order/OrderItem/quantity' && entry.action === 'изменено');
  assert.ok(quantityEntry !== undefined);
  assert.deepEqual(quantityEntry.previous?.type, { kind: 'scalar', scalar: 'int32' });
  assert.deepEqual((quantityEntry.node as AttributeNode).type, { kind: 'scalar', scalar: 'int64' });
});

test('перечень: удалённый номер не переиспользуется', () => {
  const tree = buildTree(); // Order: id 1, customer_id 2, status 3
  const withoutStatus = applied(tree.remove('shop/order/Order/status'));
  const next = applied(withoutStatus.add('shop/order/Order', { kind: 'attribute', name: 'note', type: 'string' }));
  const note = next.find('shop/order/Order/note') as AttributeNode;
  assert.equal(note.number, 4);
  // То же для значений перечисления.
  const withoutPaid = applied(next.remove('shop/order/OrderStatus/PAID'));
  const withValue = applied(withoutPaid.add('shop/order/OrderStatus', { kind: 'enum-value', name: 'REFUNDED' }));
  const refunded = withValue.find('shop/order/OrderStatus/REFUNDED');
  assert.ok(refunded !== null && refunded.kind === 'enum-value');
  assert.equal(refunded.number, 3);
});

test('перечень: загруженное дерево без изменений — пуст', () => {
  const tree = buildTree();
  assert.deepEqual(tree.changes(), []);
});

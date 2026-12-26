// Задачи 1.2–1.3, 2.1–2.3 и 3.1 изменения project-model-commit: редактор
// proto — удаление объявления с комментарием, замена типа и optional в строке
// поля, удаление импорта; писатель — каждый новый вид плана на учебном
// модуле с buf, канонический вид изменённого файла, прочие файлы байт в
// байт прежние; построение планов из перечня изменений по верхним узлам;
// сценарий commit — успех, отказы до записи, откат после записи; ответ —
// три перечня и повторный commit; достаточность перечня для миграций —
// имена таблиц, колонок и индексов выводятся из записей перечня. Нужен buf,
// службы не нужны.

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type {
  AttributeType,
  ModelSource,
  ProjectModel,
  ProjectModelActionResult,
  ProjectModelChange,
  SourceEnum,
  SourceField,
  SourceFile,
  SourceMessage,
} from '../../../src/data-model/index.ts';
import { buildProjectModel, createModelReader } from '../../../src/data-model/index.ts';
import { commitProjectModel } from '../../../src/data-model/data-modeling/index.ts';
import { CommitProjectModelUseCase } from '../../../src/data-model/data-modeling/application/commit-project-model.ts';
import type { DraftCheckResult, DraftValidator } from '../../../src/data-model/data-modeling/application/contracts.ts';
import { plansOfProjectModelChanges } from '../../../src/data-model/data-modeling/domain/plan.ts';
import type { CommitEditPlan } from '../../../src/data-model/data-modeling/domain/plan.ts';
import { DraftValidatorAdapter } from '../../../src/data-model/data-modeling/infrastructure/draft-validator.ts';
import { FileModelDraftWriter } from '../../../src/data-model/data-modeling/infrastructure/file-draft-writer.ts';
import {
  removeImportLine,
  removeLines,
  replaceFieldLine,
} from '../../../src/data-model/data-modeling/infrastructure/proto-file-editor.ts';
import { FsProjectStateReader } from '../../../src/data-model/data-modeling/infrastructure/project-state-reader.ts';
import { opensearchPropertyType, postgresColumnType, schemaName } from '../../../src/data-model/apply/index.ts';

// Временные проекты — внутри forge (git-ignored .tmp/): mise разрешает buf по cwd.
const forgeRoot = resolve(import.meta.dirname, '../../..');
const SCAFFOLD_DATE_PROTO = join(forgeRoot, 'src/data-model/data-modeling/infrastructure/scaffold/date.proto');

const PROJECT = 'shop';
const MANIFEST_SHA = 'a'.repeat(64);
const ORDER_FILE = 'proto/shop/order/v1/order.proto';
const CATEGORY_FILE = 'proto/shop/category/v1/category.proto';
const CUSTOMER_FILE = 'proto/shop/customer/v1/customer.proto';

const STRING: AttributeType = { kind: 'scalar', scalar: 'string' };
const INT64: AttributeType = { kind: 'scalar', scalar: 'int64' };
const DATE: AttributeType = { kind: 'date' };

const ORDER_PROTO = [
  'syntax = "proto3";',
  '',
  'package shop.order.v1;',
  '',
  'enum OrderStatus {',
  '  ORDER_STATUS_UNSPECIFIED = 0;',
  '  ORDER_STATUS_NEW = 1;',
  '  ORDER_STATUS_PAID = 2;',
  '}',
  '',
  'message CustomerId {',
  '  string value = 1;',
  '}',
  '',
  'message Customer {',
  '  CustomerId id = 1;',
  '  string name = 2;',
  '}',
  '',
  'message OrderId {',
  '  string value = 1;',
  '}',
  '',
  'message Order {',
  '  OrderId id = 1;',
  '  CustomerId customer_id = 2;',
  '  OrderStatus status = 3;',
  '}',
  '',
].join('\n');

const CATEGORY_PROTO = [
  'syntax = "proto3";',
  '',
  'package shop.category.v1;',
  '',
  'message CategoryId {',
  '  string value = 1;',
  '}',
  '',
  'message Category {',
  '  CategoryId id = 1;',
  '  string title = 2;',
  '}',
  '',
].join('\n');

const BUF_YAML = [
  'version: v2',
  'modules:',
  '  - path: proto',
  '  - path: vendor/googleapis',
  'lint:',
  '  use:',
  '    - MINIMAL',
  'breaking:',
  '  use:',
  '    - FILE',
  '',
].join('\n');

/** Учебный модуль: buf.yaml, vendor с date.proto, модели order и category. */
async function tempProject(files: readonly { path: string; content: string }[] = []): Promise<string> {
  await mkdir(join(forgeRoot, '.tmp/project-model-commit'), { recursive: true });
  const dir = await mkdtemp(join(forgeRoot, '.tmp/project-model-commit', 'project-'));
  await writeFile(join(dir, 'buf.yaml'), BUF_YAML, 'utf8');
  await cp(SCAFFOLD_DATE_PROTO, join(dir, 'vendor/googleapis/google/type/date.proto'), { recursive: true });
  for (const file of [
    { path: ORDER_FILE, content: ORDER_PROTO },
    { path: CATEGORY_FILE, content: CATEGORY_PROTO },
    ...files,
  ]) {
    await mkdir(join(dir, file.path, '..'), { recursive: true });
    await writeFile(join(dir, file.path), file.content, 'utf8');
  }
  return dir;
}

/** Дерево Модели проекта из модуля каталога. */
async function loadTree(projectDir: string): Promise<ProjectModel> {
  const read = await createModelReader(projectDir).read();
  assert.equal(read.kind, 'module');
  const built = buildProjectModel(PROJECT, MANIFEST_SHA, read.source);
  assert.equal(built.violations.length, 0);
  assert.ok(built.projectModel !== null);
  return built.projectModel;
}

/** Прошедшее действие — новое дерево; отказ валит тест перечнем нарушений. */
function act(result: ProjectModelActionResult): ProjectModel {
  assert.equal(result.ok, true, JSON.stringify(result.ok ? [] : result.violations));
  if (result.ok) {
    return result.projectModel;
  }
  throw new Error('недостижимо');
}

async function read(projectDir: string, path: string): Promise<string> {
  return readFile(join(projectDir, path), 'utf8');
}

test.after(async () => {
  await rm(join(forgeRoot, '.tmp/project-model-commit'), { recursive: true, force: true });
});

// -- 1.2 Редактор proto: текстовые правки ------------------------------------

test('removeLines снимает объявление вместе с комментарием над ним', () => {
  const content = [
    'syntax = "proto3";',
    '',
    'package shop.order.v1;',
    '',
    '  // Статус заказа.',
    'enum OrderStatus {',
    '  ORDER_STATUS_UNSPECIFIED = 0;',
    '}',
    '',
    'message OrderId {',
  ].join('\n');

  // Строки 6–8 — блок перечисления; комментарий строкой выше уходит с ним.
  // Пустая строка под снятым блоком остаётся: редактор — чистый текст,
  // повторные пустые снимает последующий buf format.
  assert.equal(
    removeLines(content, 6, 8),
    ['syntax = "proto3";', '', 'package shop.order.v1;', '', '', 'message OrderId {'].join('\n'),
  );
});

test('replaceFieldLine меняет тип и optional, номер и комментарий на месте', () => {
  const withComment = '  int32 quantity = 4; // число позиций';
  assert.equal(
    replaceFieldLine(withComment, 1, INT64, true),
    '  optional int64 quantity = 4; // число позиций',
  );

  const optional = '  optional string note = 5;';
  assert.equal(replaceFieldLine(optional, 1, DATE, false), '  google.type.Date note = 5;');
});

test('removeImportLine удаляет строку импорта, чужие импорты не трогает', () => {
  const content = [
    'syntax = "proto3";',
    '',
    'package shop.category.v1;',
    '',
    'import "google/type/date.proto";',
    '',
    'message CategoryId {',
  ].join('\n');

  // Редактор — чистый текст: пустые строки по сторонам импорта остаются;
  // повторные пустые снимает последующий buf format.
  assert.equal(
    removeImportLine(content, 'google/type/date.proto'),
    [
      'syntax = "proto3";',
      '',
      'package shop.category.v1;',
      '',
      '',
      'message CategoryId {',
    ].join('\n'),
  );
  assert.equal(removeImportLine(content, 'google/protobuf/timestamp.proto'), content);
});

// -- 1.3 Писатель: новые виды плана на учебном модуле -------------------------

test('писатель: change-attribute приводит файл к каноническому виду, номер на месте', async () => {
  // Неканоническая строка поля — buf format до правки выравнивает файл.
  const nonCanonical = CATEGORY_PROTO.replace('  string title = 2;', '  string title=2;');
  const project = await tempProject([{ path: CATEGORY_FILE, content: nonCanonical }]);
  const writer = new FileModelDraftWriter(project);

  const written = await writer.applyMany([
    { kind: 'change-attribute', file: CATEGORY_FILE, entityName: 'Category', attributeName: 'title', attributeType: INT64, optional: false },
  ]);

  assert.deepEqual(written.map((file) => file.path), [CATEGORY_FILE]);
  assert.equal(written[0].previous, nonCanonical);
  assert.equal(await read(project, CATEGORY_FILE), CATEGORY_PROTO.replace('  string title = 2;', '  int64 title = 2;'));
  // Прочие файлы байт в байт прежние.
  assert.equal(await read(project, ORDER_FILE), ORDER_PROTO);
});

test('писатель: remove-entity снимает сообщения Сущности и идентификатора', async () => {
  const project = await tempProject();
  const writer = new FileModelDraftWriter(project);

  await writer.applyMany([
    { kind: 'remove-entity', file: ORDER_FILE, entityName: 'Customer' },
  ]);

  const withoutCustomer = ORDER_PROTO
    .replace('message CustomerId {\n  string value = 1;\n}\n\n', '')
    .replace('message Customer {\n  CustomerId id = 1;\n  string name = 2;\n}\n\n', '');
  assert.equal(await read(project, ORDER_FILE), withoutCustomer);
});

test('писатель: remove-attribute снимает поле с комментарием и импорт Date', async () => {
  const withDate = [
    'syntax = "proto3";',
    '',
    'package shop.category.v1;',
    '',
    'import "google/type/date.proto";',
    '',
    'message CategoryId {',
    '  string value = 1;',
    '}',
    '',
    'message Category {',
    '  CategoryId id = 1;',
    '  string title = 2;',
    '  // Дата создания категории.',
    '  google.type.Date created_at = 3;',
    '}',
    '',
  ].join('\n');
  const project = await tempProject([{ path: CATEGORY_FILE, content: withDate }]);
  const writer = new FileModelDraftWriter(project);

  await writer.applyMany([
    { kind: 'remove-attribute', file: CATEGORY_FILE, entityName: 'Category', attributeName: 'created_at' },
  ]);

  // Поле с комментарием снято, импорт Date больше не нужен — снят тоже.
  assert.equal(await read(project, CATEGORY_FILE), CATEGORY_PROTO);
  assert.equal((await new DraftValidatorAdapter(project).check()).kind, 'valid');
});

test('писатель: remove-enum-value и remove-enum — правки подряд по свежим дескрипторам', async () => {
  const project = await tempProject();

  // Сначала значение: перечисление остаётся, PAID снят.
  await new FileModelDraftWriter(project).applyMany([
    { kind: 'remove-enum-value', file: ORDER_FILE, enumName: 'OrderStatus', valueName: 'ORDER_STATUS_PAID' },
  ]);
  const withoutPaid = ORDER_PROTO.replace('  ORDER_STATUS_PAID = 2;\n', '');
  assert.equal(await read(project, ORDER_FILE), withoutPaid);

  // Затем перечисление целиком — вместе с полем, которое на него ссылалось:
  // позиции второй правки — по дескрипторам, прочитанным после первой.
  await new FileModelDraftWriter(project).applyMany([
    { kind: 'remove-attribute', file: ORDER_FILE, entityName: 'Order', attributeName: 'status' },
    { kind: 'remove-enum', file: ORDER_FILE, enumName: 'OrderStatus' },
  ]);
  const withoutEnum = withoutPaid
    .replace('enum OrderStatus {\n  ORDER_STATUS_UNSPECIFIED = 0;\n  ORDER_STATUS_NEW = 1;\n}\n\n', '')
    .replace('  OrderStatus status = 3;\n', '');
  assert.equal(await read(project, ORDER_FILE), withoutEnum);
  assert.equal((await new DraftValidatorAdapter(project).check()).kind, 'valid');
});

test('писатель: add-attribute Date добавляет импорт, change-attribute убирает', async () => {
  const project = await tempProject();
  const writer = new FileModelDraftWriter(project);

  await writer.applyMany([
    {
      kind: 'add-attribute', file: CATEGORY_FILE, entityName: 'Category', attributeName: 'created_at',
      attributeType: DATE, optional: false, number: 3,
    },
  ]);
  const withImport = CATEGORY_PROTO.replace(
    'package shop.category.v1;\n',
    'package shop.category.v1;\n\nimport "google/type/date.proto";\n',
  ).replace('  string title = 2;\n', '  string title = 2;\n  google.type.Date created_at = 3;\n');
  assert.equal(await read(project, CATEGORY_FILE), withImport);
  assert.equal((await new DraftValidatorAdapter(project).check()).kind, 'valid');

  // Полей Date в файле не осталось — импорт снят.
  await writer.applyMany([
    { kind: 'change-attribute', file: CATEGORY_FILE, entityName: 'Category', attributeName: 'created_at', attributeType: STRING, optional: false },
  ]);
  const withoutImport = CATEGORY_PROTO.replace('  string title = 2;\n', '  string title = 2;\n  string created_at = 3;\n');
  assert.equal(await read(project, CATEGORY_FILE), withoutImport);
  assert.equal((await new DraftValidatorAdapter(project).check()).kind, 'valid');
});

test('писатель: create-model-file пишет файл модели с заголовком пакета', async () => {
  const project = await tempProject();
  const writer = new FileModelDraftWriter(project);

  const written = await writer.applyMany([
    {
      kind: 'create-model-file',
      file: CUSTOMER_FILE,
      packageName: 'shop.customer.v1',
      entities: [
        {
          name: 'Client',
          attributes: [
            { name: 'id', type: { kind: 'identifier', idMessageFullName: 'shop.customer.v1.ClientId' }, optional: false, number: 1 },
            { name: 'name', type: STRING, optional: false, number: 2 },
          ],
        },
      ],
      enums: [],
    },
  ]);

  assert.deepEqual(written, [
    {
      path: CUSTOMER_FILE,
      current: [
        'syntax = "proto3";',
        '',
        'package shop.customer.v1;',
        '',
        'message ClientId {',
        '  string value = 1;',
        '}',
        '',
        'message Client {',
        '  ClientId id = 1;',
        '  string name = 2;',
        '}',
        '',
      ].join('\n'),
    },
  ]);
  assert.equal((await new DraftValidatorAdapter(project).check()).kind, 'valid');
});

test('писатель: remove-model-file удаляет файлы пакета с опустевшими каталогами', async () => {
  const project = await tempProject();

  const written = await new FileModelDraftWriter(project).applyMany([
    { kind: 'remove-model-file', files: [ORDER_FILE] },
  ]);

  assert.deepEqual(written, [{ path: ORDER_FILE, previous: ORDER_PROTO }]);
  assert.equal(existsSync(join(project, ORDER_FILE)), false);
  assert.equal(existsSync(join(project, 'proto/shop/order')), false, 'опустевшие каталоги сняты');
  assert.equal(existsSync(join(project, CATEGORY_FILE)), true);
  assert.equal(existsSync(join(project, 'vendor/googleapis/google/type/date.proto')), true);
});

// -- 2.1 Планы из перечня изменений -------------------------------------------

function field(name: string, overrides: Partial<SourceField> = {}): SourceField {
  return { name, number: 1, label: 'LABEL_OPTIONAL', type: 'TYPE_STRING', inOneof: false, line: 10, ...overrides };
}

function idMessage(pkg: string, entity: string): SourceMessage {
  return { name: `${entity}Id`, fullName: `${pkg}.${entity}Id`, fields: [field('value')], line: 4 };
}

function entityMessage(pkg: string, name: string, extra: readonly SourceField[], line = 8): SourceMessage {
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

/** Источник учебного проекта: модели order и category — как на диске. */
function trainingSource(): ModelSource {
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
  const category: SourceFile = {
    name: CATEGORY_FILE,
    package: 'shop.category.v1',
    messages: [
      idMessage('shop.category.v1', 'Category'),
      entityMessage('shop.category.v1', 'Category', [field('title', { number: 2, line: 11 })], 8),
    ],
    enums: [],
  };
  return { files: [order, category] };
}

function buildTree(source: ModelSource): ProjectModel {
  const result = buildProjectModel(PROJECT, MANIFEST_SHA, source);
  assert.equal(result.violations.length, 0);
  assert.ok(result.projectModel !== null);
  return result.projectModel;
}

test('планы из перечня: удалённая модель и добавленный Атрибут — по верхним узлам', () => {
  let tree = buildTree(trainingSource());
  tree = act(tree.remove('shop/order'));
  tree = act(tree.add('shop/category/Category', { kind: 'attribute', name: 'status', type: 'string', optional: false }));

  const plans = plansOfProjectModelChanges(tree, tree.changes());

  // Дети удалённой модели отдельных планов не получают: удаление пакета
  // покрывает весь состав, добавленный Атрибут — план дополнения.
  assert.deepEqual(plans, [
    { kind: 'remove-model-file', files: [ORDER_FILE] },
    {
      kind: 'add-attribute',
      file: CATEGORY_FILE,
      entityName: 'Category',
      attributeName: 'status',
      attributeType: STRING,
      optional: false,
      number: 3,
    },
  ] satisfies CommitEditPlan[]);
});

test('планы из перечня: новая модель — один план файла со всем составом', () => {
  let tree = buildTree(trainingSource());
  tree = act(tree.add('shop', { kind: 'model', name: 'customer' }));
  tree = act(tree.add('shop/customer', { kind: 'entity', name: 'Client' }));

  const plans = plansOfProjectModelChanges(tree, tree.changes());

  assert.deepEqual(plans, [
    {
      kind: 'create-model-file',
      file: CUSTOMER_FILE,
      packageName: 'shop.customer.v1',
      entities: [
        {
          name: 'Client',
          attributes: [{ name: 'id', type: { kind: 'identifier', idMessageFullName: 'shop.customer.v1.ClientId' }, optional: false, number: 1 }],
        },
      ],
      enums: [],
    },
  ] satisfies CommitEditPlan[]);
});

test('планы из перечня: новая Сущность — план Сущности и Атрибуты сверх id', () => {
  let tree = buildTree(trainingSource());
  tree = act(tree.add('shop/category/Category', { kind: 'attribute', name: 'note', type: 'string', optional: false }));
  tree = act(tree.add('shop/category', { kind: 'entity', name: 'Tag' }));
  tree = act(tree.add('shop/category/Tag', { kind: 'attribute', name: 'address', type: 'string', optional: false }));

  const plans = plansOfProjectModelChanges(tree, tree.changes());

  // Поле id покрыто планом новой Сущности — отдельного плана ему нет;
  // Атрибуты сверх id получают свои планы дополнения — в порядке перечня.
  assert.deepEqual(
    plans.map((plan) => [plan.kind, 'entityName' in plan ? plan.entityName : '', 'attributeName' in plan ? plan.attributeName : '']),
    [
      ['add-attribute', 'Category', 'note'],
      ['add-entity', 'Tag', ''],
      ['add-attribute', 'Tag', 'address'],
    ],
  );
});

// -- 2.2 и 2.3 Сценарий commit -------------------------------------------------

test('commit: правки записаны, модуль после записи проходит Сверку 1', async () => {
  const project = await tempProject();
  let tree = await loadTree(project);
  tree = act(tree.add('shop/category/Category', { kind: 'attribute', name: 'note', type: 'string', optional: true }));

  const output = await commitProjectModel({ projectModel: tree, projectDir: project });

  assert.equal(output.status, 'committed');
  if (output.status !== 'committed') {
    return;
  }
  // Атрибут записан с назначенным номером; прочие файлы байт в байт прежние.
  assert.equal(
    await read(project, CATEGORY_FILE),
    CATEGORY_PROTO.replace('  string title = 2;\n', '  string title = 2;\n  optional string note = 3;\n'),
  );
  assert.equal(await read(project, ORDER_FILE), ORDER_PROTO);
  assert.equal((await new DraftValidatorAdapter(project).check()).kind, 'valid');
  assert.ok(output.changes.some((entry) => entry.path === 'shop/category/Category/note' && entry.action === 'добавлено'));
});

test('commit: отказ без buf.yaml — файлы не тронуты', async () => {
  const project = await tempProject();
  const tree = await loadTree(project);
  await rm(join(project, 'buf.yaml'));

  const output = await commitProjectModel({ projectModel: tree, projectDir: project });

  assert.equal(output.status, 'refused');
  if (output.status === 'refused') {
    assert.match(output.refusals[0].message, /buf\.yaml/);
  }
  assert.equal(await read(project, CATEGORY_FILE), CATEGORY_PROTO);
});

test('commit: нарушения модуля до записи — отказ, файлы при вызвавшем', async () => {
  const project = await tempProject();
  const tree = await loadTree(project);
  // Модуль сломан после загрузки: Сущность без сообщения-идентификатора.
  const broken = [
    'syntax = "proto3";',
    '',
    'package shop.order.v1;',
    '',
    'message Customer {',
    '  string id = 1;',
    '  string name = 2;',
    '}',
    '',
  ].join('\n');
  await writeFile(join(project, ORDER_FILE), broken, 'utf8');

  const output = await commitProjectModel({ projectModel: tree, projectDir: project });

  assert.equal(output.status, 'refused');
  if (output.status === 'refused') {
    assert.ok(output.refusals.length > 0);
  }
  assert.equal(await read(project, ORDER_FILE), broken);
  assert.equal(await read(project, CATEGORY_FILE), CATEGORY_PROTO);
});

/** Валидатор со сценарием ответов по вызовам: до записи, после записи. */
function scriptedValidator(results: readonly DraftCheckResult[]): DraftValidator {
  let calls = 0;
  return {
    check: async () => {
      const result = results[Math.min(calls, results.length - 1)];
      calls += 1;
      return result;
    },
  };
}

const VALID: DraftCheckResult = {
  kind: 'valid',
  model: { entities: [], enums: [] },
  source: { files: [] },
};

test('commit: нарушения после записи — файлы байт в байт прежние, созданные убраны', async () => {
  const project = await tempProject();
  let tree = await loadTree(project);
  tree = act(tree.add('shop/category/Category', { kind: 'attribute', name: 'note', type: 'string', optional: false }));
  tree = act(tree.add('shop', { kind: 'model', name: 'customer' }));
  tree = act(tree.add('shop/customer', { kind: 'entity', name: 'Client' }));
  tree = act(tree.remove('shop/order'));

  const useCase = new CommitProjectModelUseCase({
    validator: scriptedValidator([VALID, { kind: 'invalid', violations: [{ file: CATEGORY_FILE, line: 9, message: 'нарушение после записи' }] }]),
    writer: new FileModelDraftWriter(project),
    stateReader: new FsProjectStateReader(project),
  });
  const output = await useCase.execute({ projectModel: tree });

  assert.equal(output.status, 'refused');
  if (output.status === 'refused') {
    assert.equal(output.refusals[0].message, 'нарушение после записи');
  }
  assert.equal(await read(project, CATEGORY_FILE), CATEGORY_PROTO, 'изменённый файл возвращён к прежнему виду');
  assert.equal(await read(project, ORDER_FILE), ORDER_PROTO, 'удалённый файл пакета восстановлен с каталогами');
  assert.equal(existsSync(join(project, CUSTOMER_FILE)), false, 'созданный файл убран');
});

test('commit: ответ несёт три перечня — изменённые, новые, удалённые', async () => {
  const project = await tempProject();
  const orderBefore = await read(project, ORDER_FILE);
  let tree = await loadTree(project);
  tree = act(tree.change('shop/category/Category/title', { type: 'int64' }));
  // Модель order снимается до добавления customer: имя Сущности Customer
  // занимает элемент схемы на уровне проекта.
  tree = act(tree.remove('shop/order'));
  tree = act(tree.add('shop', { kind: 'model', name: 'customer' }));
  tree = act(tree.add('shop/customer', { kind: 'entity', name: 'Customer' }));

  const output = await commitProjectModel({ projectModel: tree, projectDir: project });

  assert.equal(output.status, 'committed');
  if (output.status !== 'committed') {
    return;
  }
  assert.deepEqual(output.updated.map((file) => file.path), [CATEGORY_FILE]);
  assert.match(output.updated[0].content, /int64 title = 2;/);
  assert.deepEqual(output.created.map((file) => file.path), [CUSTOMER_FILE]);
  assert.match(output.created[0].content, /message Customer \{/);
  assert.deepEqual(output.deleted.map((file) => file.path), [ORDER_FILE]);
  assert.equal(output.deleted[0].content, orderBefore);
  // «Получить изменения»: записи всех трёх моделей.
  const models = new Set(output.changes.map((entry) => entry.model));
  assert.deepEqual([...models].sort(), ['category', 'customer', 'order']);
  assert.equal((await new DraftValidatorAdapter(project).check()).kind, 'valid');
});

test('commit без правок и повторный commit — пустые перечни, файлы не изменены', async () => {
  const project = await tempProject();
  const tree = await loadTree(project);

  const noChanges = await commitProjectModel({ projectModel: tree, projectDir: project });
  assert.equal(noChanges.status, 'committed');
  if (noChanges.status === 'committed') {
    assert.deepEqual(noChanges.updated, []);
    assert.deepEqual(noChanges.created, []);
    assert.deepEqual(noChanges.deleted, []);
    assert.deepEqual(noChanges.changes, []);
  }
  assert.equal(await read(project, CATEGORY_FILE), CATEGORY_PROTO);

  // Commit с правками, затем повторный commit деревом из ответа.
  let edited = act(tree.add('shop/category/Category', { kind: 'attribute', name: 'note', type: 'string', optional: false }));
  const committed = await commitProjectModel({ projectModel: edited, projectDir: project });
  assert.equal(committed.status, 'committed');
  if (committed.status !== 'committed') {
    return;
  }
  const afterFirst = await read(project, CATEGORY_FILE);

  const again = await commitProjectModel({ projectModel: committed.projectModel, projectDir: project });
  assert.equal(again.status, 'committed');
  if (again.status === 'committed') {
    assert.deepEqual(again.updated, []);
    assert.deepEqual(again.created, []);
    assert.deepEqual(again.deleted, []);
    assert.deepEqual(again.changes, []);
  }
  assert.equal(await read(project, CATEGORY_FILE), afterFirst);
});

// -- 3.1 Достаточность перечня для миграций -----------------------------------

/** Вывод имён схемы из записей перечня — правилами «Наката», без чтения
 *  Моделей данных: таблица и индекс Сущности, колонка и её типы. */
function migrationNamesOf(entry: ProjectModelChange): {
  readonly table?: string;
  readonly index?: string;
  readonly column?: string;
  readonly columnType?: string;
  readonly propertyType?: unknown;
} {
  if (entry.elementType === 'сущность') {
    const name = schemaName(entry.name);
    return { table: name, index: name };
  }
  if (entry.elementType === 'поле' && entry.node.kind === 'attribute') {
    return {
      column: schemaName(entry.name),
      columnType: postgresColumnType(entry.node.type, new Map()),
      propertyType: opensearchPropertyType(entry.node.type),
    };
  }
  return {};
}

test('перечня достаточно для миграций: имена выводятся из записей', () => {
  let tree = buildTree(trainingSource());
  tree = act(tree.remove('shop/order'));
  tree = act(tree.add('shop/category/Category', { kind: 'attribute', name: 'note', type: 'string', optional: false }));

  const changes = tree.changes();

  // Удалённая Сущность Order — таблица и индекс из записи.
  const order = changes.find((entry) => entry.elementType === 'сущность' && entry.name === 'Order');
  assert.ok(order !== undefined);
  assert.deepEqual(migrationNamesOf(order), { table: 'order', index: 'order' });

  // Добавленный Атрибут note — колонка с типами колонки и свойства.
  const note = changes.find((entry) => entry.elementType === 'поле' && entry.name === 'note');
  assert.ok(note !== undefined);
  assert.deepEqual(migrationNamesOf(note), {
    column: 'note',
    columnType: 'text',
    propertyType: { type: 'text', fields: { keyword: { type: 'keyword' } } },
  });

  // Удалённая модель order — таблицы и индексы каждой её Сущности.
  const removedEntities = changes
    .filter((entry) => entry.model === 'order' && entry.elementType === 'сущность')
    .map(migrationNamesOf);
  assert.deepEqual(removedEntities, [
    { table: 'customer', index: 'customer' },
    { table: 'order', index: 'order' },
  ]);
});

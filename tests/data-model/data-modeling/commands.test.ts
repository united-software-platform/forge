// Задача 4.2: запись по дескрипторам — сценарии дельты model-formation:
// Сущность, Атрибут с номером и optional, обозначения типов и импорты,
// перечисление, значение, расположение, канонический вид, прочие файлы,
// воспроизводимость, рукописная раскладка. Нужен buf, службы не нужны (D12).

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  AddAttributeUseCase,
  AddEntityUseCase,
  AddEnumUseCase,
  AddEnumValueUseCase,
  CheckModelUseCase,
  InitModelUseCase,
} from '../../../src/data-model/data-modeling/application/edit-draft.ts';
import type { CommandOutput } from '../../../src/data-model/data-modeling/application/contracts.ts';
import { DraftValidatorAdapter } from '../../../src/data-model/data-modeling/infrastructure/draft-validator.ts';
import { FileModelDraftWriter } from '../../../src/data-model/data-modeling/infrastructure/file-draft-writer.ts';
import { FsProjectStateReader } from '../../../src/data-model/data-modeling/infrastructure/project-state-reader.ts';

// Временные проекты — внутри forge (git-ignored .tmp/): mise разрешает buf по cwd.
const forgeRoot = resolve(import.meta.dirname, '../../..');
const MODEL = 'proto/shop/orders/v1/orders.proto';
const PKG = 'shop.orders.v1';
const RECORD = '{"model":"orders","project":"shop","changeId":"test"}\n';

const BUF_YAML = `version: v2
modules:
  - path: proto
lint:
  use:
    - MINIMAL
breaking:
  use:
    - FILE
`;

interface Toolset {
  init: InitModelUseCase;
  addEntity: AddEntityUseCase;
  addAttribute: AddAttributeUseCase;
  addEnum: AddEnumUseCase;
  addEnumValue: AddEnumValueUseCase;
  check: CheckModelUseCase;
}

function toolset(project: string): Toolset {
  const validator = new DraftValidatorAdapter(project);
  const writer = new FileModelDraftWriter(project);
  const stateReader = new FsProjectStateReader(project);
  const deps = { validator, writer };
  return {
    init: new InitModelUseCase({ stateReader, ...deps }),
    addEntity: new AddEntityUseCase({ ...deps, stateReader }),
    addAttribute: new AddAttributeUseCase(deps),
    addEnum: new AddEnumUseCase({ ...deps, stateReader }),
    addEnumValue: new AddEnumValueUseCase(deps),
    check: new CheckModelUseCase({ validator }),
  };
}

async function tempProject(files: readonly { path: string; content: string }[] = []): Promise<string> {
  await mkdir(join(forgeRoot, '.tmp/commands'), { recursive: true });
  const dir = await mkdtemp(join(forgeRoot, '.tmp/commands', 'project-'));
  await writeFile(join(dir, '.forge-work.json'), RECORD, 'utf8');
  for (const file of files) {
    await mkdir(join(dir, file.path, '..'), { recursive: true });
    await writeFile(join(dir, file.path), file.content, 'utf8');
  }
  return dir;
}

function ok(output: CommandOutput): asserts output is { status: 'ok'; messages: readonly string[] } {
  assert.equal(output.status, 'ok');
}

async function initShopOrders(project: string): Promise<Toolset> {
  const tools = toolset(project);
  ok(await tools.init.execute());
  return tools;
}

test.after(async () => {
  await rm(join(forgeRoot, '.tmp/commands'), { recursive: true, force: true });
});

test('Сущность: сообщение-идентификатор и сообщение с полем id = 1', async () => {
  const project = await tempProject();
  const tools = await initShopOrders(project);

  ok(await tools.addEntity.execute({ entityName: 'Customer' }));

  assert.equal(
    await readFile(join(project, MODEL), 'utf8'),
    [
      'syntax = "proto3";',
      '',
      'package ' + PKG + ';',
      '',
      'message CustomerId {',
      '  string value = 1;',
      '}',
      '',
      'message Customer {',
      '  CustomerId id = 1;',
      '}',
      '',
    ].join('\n'),
  );
  ok(await tools.check.execute({}));
});

test('Атрибут: следующий номер, optional по флагу', async () => {
  const project = await tempProject();
  const tools = await initShopOrders(project);
  ok(await tools.addEntity.execute({ entityName: 'Customer' }));

  ok(await tools.addAttribute.execute({ entityName: 'Customer', attributeName: 'name', typeDesignation: 'string', optional: false }));
  ok(await tools.addAttribute.execute({ entityName: 'Customer', attributeName: 'note', typeDesignation: 'string', optional: true }));

  const content = await readFile(join(project, MODEL), 'utf8');
  assert.match(content, /string name = 2;/);
  assert.match(content, /optional string note = 3;/);
});

test('обозначения типов: скаляр, Timestamp, Date, перечисление, ссылка; импорт один', async () => {
  const project = await tempProject();
  const tools = await initShopOrders(project);
  ok(await tools.addEntity.execute({ entityName: 'Customer' }));
  ok(await tools.addEntity.execute({ entityName: 'Order' }));
  ok(await tools.addEnum.execute({ enumName: 'OrderStatus', values: ['NEW', 'PAID'] }));

  ok(await tools.addAttribute.execute({ entityName: 'Customer', attributeName: 'birth_date', typeDesignation: 'Date', optional: false }));
  ok(await tools.addAttribute.execute({ entityName: 'Customer', attributeName: 'registered_at', typeDesignation: 'Timestamp', optional: false }));
  ok(await tools.addAttribute.execute({ entityName: 'Customer', attributeName: 'renewed_at', typeDesignation: 'Timestamp', optional: false }));
  ok(await tools.addAttribute.execute({ entityName: 'Order', attributeName: 'status', typeDesignation: 'OrderStatus', optional: false }));
  ok(await tools.addAttribute.execute({ entityName: 'Order', attributeName: 'buyer', typeDesignation: 'Customer', optional: false }));
  ok(await tools.addAttribute.execute({ entityName: 'Order', attributeName: 'amount', typeDesignation: 'int64', optional: false }));

  const content = await readFile(join(project, MODEL), 'utf8');
  assert.match(content, /google\.type\.Date birth_date = 2;/);
  assert.match(content, /google\.protobuf\.Timestamp registered_at = 3;/);
  assert.match(content, /google\.protobuf\.Timestamp renewed_at = 4;/);
  assert.match(content, /OrderStatus status = 2;/);
  assert.match(content, /CustomerId buyer = 3;/);
  assert.match(content, /int64 amount = 4;/);
  // Сценарий «Импорт не дублируется»: два Атрибута Timestamp — один импорт.
  assert.equal(content.match(/google\/protobuf\/timestamp\.proto/g)?.length, 1);
  assert.equal(content.match(/google\/type\/date\.proto/g)?.length, 1);
  ok(await tools.check.execute({}));
});

test('перечисление: нулевое значение и префикс имён', async () => {
  const project = await tempProject();
  const tools = await initShopOrders(project);

  ok(await tools.addEnum.execute({ enumName: 'OrderStatus', values: ['NEW', 'PAID'] }));

  const content = await readFile(join(project, MODEL), 'utf8');
  assert.match(content, /ORDER_STATUS_UNSPECIFIED = 0;/);
  assert.match(content, /ORDER_STATUS_NEW = 1;/);
  assert.match(content, /ORDER_STATUS_PAID = 2;/);
});

test('значение перечисления: следующий номер и префикс', async () => {
  const project = await tempProject();
  const tools = await initShopOrders(project);
  ok(await tools.addEnum.execute({ enumName: 'OrderStatus', values: ['NEW', 'PAID'] }));

  ok(await tools.addEnumValue.execute({ enumName: 'OrderStatus', valueName: 'CANCELLED' }));

  const content = await readFile(join(project, MODEL), 'utf8');
  assert.match(content, /ORDER_STATUS_CANCELLED = 3;/);
});

test('расположение: Атрибут — в файл своей Сущности, прочие файлы не изменены', async () => {
  const orderProto = [
    'syntax = "proto3";',
    '',
    'package ' + PKG + ';',
    '',
    'message OrderId {',
    '  string value = 1;',
    '}',
    '',
    'message Order {',
    '  OrderId id = 1;',
    '  optional string note = 2;',
    '}',
    '',
  ].join('\n');
  const modelProto = [
    'syntax = "proto3";',
    '',
    'package ' + PKG + ';',
    '',
    'message CustomerId {',
    '  string value = 1;',
    '}',
    '',
    'message Customer {',
    '  CustomerId id = 1;',
    '}',
    '',
  ].join('\n');
  const project = await tempProject([
    { path: 'buf.yaml', content: BUF_YAML },
    { path: 'proto/shop/orders/v1/order.proto', content: orderProto },
    { path: 'proto/shop/orders/v1/orders.proto', content: modelProto },
  ]);
  const tools = toolset(project);

  ok(await tools.addAttribute.execute({ entityName: 'Order', attributeName: 'title', typeDesignation: 'string', optional: false }));

  const order = await readFile(join(project, 'proto/shop/orders/v1/order.proto'), 'utf8');
  assert.match(order, /string title = 3;/);
  // Сценарий «Прочие файлы»: model.proto байт в байт прежний.
  assert.equal(await readFile(join(project, 'proto/shop/orders/v1/orders.proto'), 'utf8'), modelProto);
});

test('расположение: файла модели нет — создаётся в каталоге пакета', async () => {
  const project = await tempProject([
    { path: 'buf.yaml', content: BUF_YAML },
    {
      path: 'proto/shop/orders/v1/order.proto',
      content: [
        'syntax = "proto3";',
        '',
        'package ' + PKG + ';',
        '',
        'message OrderId {',
        '  string value = 1;',
        '}',
        '',
        'message Order {',
        '  OrderId id = 1;',
        '}',
        '',
      ].join('\n'),
    },
  ]);
  const tools = toolset(project);

  ok(await tools.addEntity.execute({ entityName: 'Customer' }));

  assert.equal(
    await readFile(join(project, MODEL), 'utf8'),
    [
      'syntax = "proto3";',
      '',
      'package ' + PKG + ';',
      '',
      'message CustomerId {',
      '  string value = 1;',
      '}',
      '',
      'message Customer {',
      '  CustomerId id = 1;',
      '}',
      '',
    ].join('\n'),
  );
  ok(await tools.check.execute({}));
});

test('расположение: Сущность второй модели проекта — файл по адресу записи, пакет другой модели не тронут', async () => {
  // Сценарий «Сущность второй модели проекта»: модуль содержит
  // proto/experience/user/v1/user.proto, запись называет проект experience
  // и модель achievement-case — Сущность AchievementCase записана в файл
  // второй модели с пакетом experience.achievement_case.v1, user.proto
  // байт в байт прежний.
  const userProto = [
    'syntax = "proto3";',
    '',
    'package experience.user.v1;',
    '',
    'message UserId {',
    '  string value = 1;',
    '}',
    '',
    'message User {',
    '  UserId id = 1;',
    '}',
    '',
  ].join('\n');
  const project = await tempProject([
    { path: 'buf.yaml', content: BUF_YAML },
    { path: 'proto/experience/user/v1/user.proto', content: userProto },
  ]);
  await writeFile(join(project, '.forge-work.json'), '{"model":"achievement-case","project":"experience","changeId":"test"}\n', 'utf8');
  const tools = toolset(project);

  ok(await tools.addEntity.execute({ entityName: 'AchievementCase' }));

  assert.equal(
    await readFile(join(project, 'proto/experience/achievement_case/v1/achievement_case.proto'), 'utf8'),
    [
      'syntax = "proto3";',
      '',
      'package experience.achievement_case.v1;',
      '',
      'message AchievementCaseId {',
      '  string value = 1;',
      '}',
      '',
      'message AchievementCase {',
      '  AchievementCaseId id = 1;',
      '}',
      '',
    ].join('\n'),
  );
  assert.equal(await readFile(join(project, 'proto/experience/user/v1/user.proto'), 'utf8'), userProto, 'user.proto байт в байт прежний');
  ok(await tools.check.execute({}));
});

test('канонический вид: рукописная раскладка приводится к формату buf', async () => {
  const project = await tempProject([
    { path: 'buf.yaml', content: BUF_YAML },
    {
      path: 'proto/shop/orders/v1/order.proto',
      content: [
        'syntax   = "proto3";',
        '',
        'package ' + PKG + ';',
        '',
        'message OrderId { string value = 1; }',
        '',
        'message   Order',
        '{',
        'OrderId id = 1;',
        '\toptional string note = 2;',
        '}',
        '',
      ].join('\n'),
    },
  ]);
  const tools = toolset(project);

  ok(await tools.addAttribute.execute({ entityName: 'Order', attributeName: 'title', typeDesignation: 'string', optional: false }));

  // Сценарий «Рукописная раскладка»: файл приведён к каноническому виду.
  assert.equal(
    await readFile(join(project, 'proto/shop/orders/v1/order.proto'), 'utf8'),
    [
      'syntax = "proto3";',
      '',
      'package ' + PKG + ';',
      '',
      'message OrderId {',
      '  string value = 1;',
      '}',
      '',
      'message Order {',
      '  OrderId id = 1;',
      '  optional string note = 2;',
      '  string title = 3;',
      '}',
      '',
    ].join('\n'),
  );
  ok(await tools.check.execute({}));
});

test('воспроизводимость: одна последовательность команд — те же байты', async () => {
  const first = await tempProject();
  const second = await tempProject();

  for (const project of [first, second]) {
    const tools = await initShopOrders(project);
    ok(await tools.addEntity.execute({ entityName: 'Customer' }));
    ok(await tools.addEnum.execute({ enumName: 'OrderStatus', values: ['NEW', 'PAID'] }));
    ok(await tools.addEntity.execute({ entityName: 'Order' }));
    ok(await tools.addAttribute.execute({ entityName: 'Customer', attributeName: 'birth_date', typeDesignation: 'Date', optional: false }));
    ok(await tools.addAttribute.execute({ entityName: 'Customer', attributeName: 'name', typeDesignation: 'string', optional: false }));
    ok(await tools.addAttribute.execute({ entityName: 'Order', attributeName: 'status', typeDesignation: 'OrderStatus', optional: false }));
    ok(await tools.addAttribute.execute({ entityName: 'Order', attributeName: 'buyer', typeDesignation: 'Customer', optional: false }));
    ok(await tools.check.execute({}));
  }

  assert.equal(
    await readFile(join(first, MODEL), 'utf8'),
    await readFile(join(second, MODEL), 'utf8'),
  );
});

test('Намерение вне Инструмента: intent.md не меняется командой', async () => {
  const project = await tempProject([{ path: 'intent.md', content: 'хочу справочник клиентов\n' }]);
  const tools = await initShopOrders(project);

  ok(await tools.addEntity.execute({ entityName: 'Customer' }));

  assert.equal(await readFile(join(project, 'intent.md'), 'utf8'), 'хочу справочник клиентов\n');
});

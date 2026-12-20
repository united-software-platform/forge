// Задача 1.1: сценарий на фейковых портах — с фиксированными часами сценарий
// передаёт адаптеру реляционной цели базовую отметку; при нарушениях порт
// записи не вызывается; при чистой модели результат создан для каждой цели.
// Конфигурации целей нет: обе цели выводятся всегда, схема public и пустой
// префикс — константы (сценарии «Обе цели настроены», «Схема public»,
// «Имя индекса без префикса»).

import test from 'node:test';
import assert from 'node:assert/strict';
import { ApplyDataOutputUseCase } from '../../../src/data-model/apply/application/apply-data-output-use-case.ts';
import { LiquibaseChangelogAdapter } from '../../../src/data-model/apply/infrastructure/liquibase/adapter.ts';
import { OpensearchIndexAdapter } from '../../../src/data-model/apply/infrastructure/opensearch/adapter.ts';
import type {
  Clock,
  OpensearchTargetAdapter,
  PostgresqlTargetAdapter,
  ResultFile,
  ResultWriter,
} from '../../../src/data-model/apply/application/contracts.ts';
import type {
  DomainModel,
  ModelReadResult,
  ModelReader,
} from '../../../src/data-model/index.ts';
import type { ModelSource } from '../../../src/data-model/index.ts';

function cleanSource(): ModelSource {
  return {
    files: [
      {
        name: 'case/model.proto',
        package: 'case',
        messages: [
          { name: 'DocId', fullName: 'case.DocId', line: 1, fields: [{ name: 'value', number: 1, label: 'LABEL_OPTIONAL', type: 'TYPE_STRING', inOneof: false, line: 1 }] },
          {
            name: 'Doc', fullName: 'case.Doc', line: 3,
            fields: [
              { name: 'id', number: 1, label: 'LABEL_OPTIONAL', type: 'TYPE_MESSAGE', typeName: '.case.DocId', inOneof: false, line: 4 },
              { name: 'title', number: 2, label: 'LABEL_OPTIONAL', type: 'TYPE_STRING', inOneof: false, line: 5 },
            ],
          },
        ],
        enums: [],
      },
    ],
  };
}

function violatingSource(): ModelSource {
  return {
    files: [
      {
        name: 'case/model.proto',
        package: 'case',
        messages: [
          { name: 'DocId', fullName: 'case.DocId', line: 1, fields: [{ name: 'value', number: 1, label: 'LABEL_OPTIONAL', type: 'TYPE_STRING', inOneof: false, line: 1 }] },
          {
            name: 'Doc', fullName: 'case.Doc', line: 3,
            fields: [
              { name: 'id', number: 1, label: 'LABEL_OPTIONAL', type: 'TYPE_MESSAGE', typeName: '.case.DocId', inOneof: false, line: 4 },
              { name: 'count', number: 2, label: 'LABEL_OPTIONAL', type: 'TYPE_UINT32', inOneof: false, line: 5 },
            ],
          },
        ],
        enums: [],
      },
    ],
  };
}

function fakeModelReader(result: ModelReadResult): ModelReader {
  return { read: async () => result };
}

/** Часы, стоящие на 2026-12-09 00:15:47 UTC. */
function fixedClock(): Clock {
  return { now: () => new Date('2026-12-09T00:15:47Z') };
}

function recordingWriter(): ResultWriter & { written: readonly (readonly ResultFile[])[] } {
  const written: readonly (readonly ResultFile[])[] = [];
  return {
    written,
    write: async (files) => {
      (written as (readonly ResultFile[])[]).push(files);
    },
  };
}

/** Адаптер реляционной цели, запоминающий базовую отметку и цель. */
function recordingPgAdapter(): PostgresqlTargetAdapter & {
  timestamps: string[];
  schemas: string[];
} {
  const timestamps: string[] = [];
  const schemas: string[] = [];
  return {
    timestamps,
    schemas,
    render: (_model: DomainModel, target, baseTimestamp) => {
      timestamps.push(baseTimestamp.digits);
      schemas.push(target.schema);
      return [{ path: 'changelogs/objects/tables/example.sql', content: 'example' }];
    },
  };
}

const fakeOsAdapter: OpensearchTargetAdapter = {
  render: () => [{ path: 'opensearch/doc.json', content: 'example' }],
};

test('при нарушениях порт записи не вызывается', async () => {
  const writer = recordingWriter();
  const useCase = new ApplyDataOutputUseCase({
    modelReader: fakeModelReader({ kind: 'module', source: violatingSource() }),
    resultWriter: writer,
    clock: fixedClock(),
    postgresqlAdapter: recordingPgAdapter(),
    opensearchAdapter: fakeOsAdapter,
  });

  const output = await useCase.execute();
  assert.equal(output.status, 'violations');
  assert.equal(writer.written.length, 0, 'порт записи не вызван');
});

test('фиксированные часы: адаптеру передана базовая отметка 20261209001500', async () => {
  const pgAdapter = recordingPgAdapter();
  const useCase = new ApplyDataOutputUseCase({
    modelReader: fakeModelReader({ kind: 'module', source: cleanSource() }),
    resultWriter: recordingWriter(),
    clock: fixedClock(),
    postgresqlAdapter: pgAdapter,
    opensearchAdapter: fakeOsAdapter,
  });

  const output = await useCase.execute();
  assert.equal(output.status, 'written');
  assert.deepEqual(pgAdapter.timestamps, ['20261209001500']);
});

test('Обе цели настроены: результат создан для каждой цели', async () => {
  const writer = recordingWriter();
  const useCase = new ApplyDataOutputUseCase({
    modelReader: fakeModelReader({ kind: 'module', source: cleanSource() }),
    resultWriter: writer,
    clock: fixedClock(),
    postgresqlAdapter: recordingPgAdapter(),
    opensearchAdapter: fakeOsAdapter,
  });

  const output = await useCase.execute();
  assert.equal(output.status, 'written');
  assert.deepEqual(output.files, ['changelogs/objects/tables/example.sql', 'opensearch/doc.json']);
  assert.equal(writer.written.length, 1);
});

/** Модель с одной Сущностью Customer — для сценариев констант целей. */
function customerSource(): ModelSource {
  return {
    files: [
      {
        name: 'case/model.proto',
        package: 'case',
        messages: [
          { name: 'CustomerId', fullName: 'case.CustomerId', line: 1, fields: [{ name: 'value', number: 1, label: 'LABEL_OPTIONAL', type: 'TYPE_STRING', inOneof: false, line: 1 }] },
          {
            name: 'Customer', fullName: 'case.Customer', line: 3,
            fields: [
              { name: 'id', number: 1, label: 'LABEL_OPTIONAL', type: 'TYPE_MESSAGE', typeName: '.case.CustomerId', inOneof: false, line: 4 },
              { name: 'title', number: 2, label: 'LABEL_OPTIONAL', type: 'TYPE_STRING', inOneof: false, line: 5 },
            ],
          },
        ],
        enums: [],
      },
    ],
  };
}

test('Схема public: changeset создания таблицы строит таблицу в схеме public', async () => {
  const writer = recordingWriter();
  const useCase = new ApplyDataOutputUseCase({
    modelReader: fakeModelReader({ kind: 'module', source: customerSource() }),
    resultWriter: writer,
    clock: fixedClock(),
    postgresqlAdapter: new LiquibaseChangelogAdapter(),
  });

  const output = await useCase.execute();
  assert.equal(output.status, 'written');
  const table = writer.written[0].find((file) => file.path.endsWith('_create_table_customer.sql'));
  assert.ok(table !== undefined, 'changeset создания таблицы записан');
  assert.match(table.content, /CREATE TABLE "public"\."customer"/);
});

test('Имя индекса без префикса: файл Index JSON назван именем Сущности', async () => {
  const writer = recordingWriter();
  const useCase = new ApplyDataOutputUseCase({
    modelReader: fakeModelReader({ kind: 'module', source: customerSource() }),
    resultWriter: writer,
    clock: fixedClock(),
    opensearchAdapter: new OpensearchIndexAdapter(),
  });

  const output = await useCase.execute();
  assert.equal(output.status, 'written');
  assert.deepEqual(output.files, ['opensearch/customer.json']);
});

test('пустой модуль: статус empty, записи нет', async () => {
  const writer = recordingWriter();
  const useCase = new ApplyDataOutputUseCase({
    modelReader: fakeModelReader({ kind: 'empty' }),
    resultWriter: writer,
    clock: fixedClock(),
  });

  const output = await useCase.execute();
  assert.equal(output.status, 'empty');
  assert.equal(writer.written.length, 0);
});

/** Источник базового комплекта: changeset базовой модели Role/User. */
function fakeBaseKitSource(): { read: () => Promise<readonly { path: string; content: string }[]> } {
  const changesets = [
    {
      path: 'changelogs/objects/types/Version20261208000000_create_type_role.sql',
      content:
        '-- liquibase formatted sql\n\n' +
        '-- changeset forge:create-enum-role logicalFilePath:changelogs/objects/types/Version20261208000000_create_type_role.sql\n' +
        "CREATE TYPE \"role\" AS ENUM ('ROLE_ADMIN', 'ROLE_USER');\n" +
        '-- rollback DROP TYPE "role";\n',
    },
    {
      path: 'changelogs/objects/tables/Version20261208000100_create_table_user.sql',
      content:
        '-- liquibase formatted sql\n\n' +
        '-- changeset forge:create-table-user logicalFilePath:changelogs/objects/tables/Version20261208000100_create_table_user.sql\n' +
        'CREATE TABLE "public"."user" (\n    "id" uuid NOT NULL,\n    "email" text NOT NULL,\n    "role" role NOT NULL\n);\n' +
        '-- rollback DROP TABLE "public"."user";\n',
    },
    {
      path: 'changelogs/objects/primarykeys/Version20261208000200_create_primarykey_user.sql',
      content:
        '-- liquibase formatted sql\n\n' +
        '-- changeset forge:add-primary-key-user logicalFilePath:changelogs/objects/primarykeys/Version20261208000200_create_primarykey_user.sql\n' +
        'ALTER TABLE "public"."user" ADD CONSTRAINT "pk_user" PRIMARY KEY ("id");\n' +
        '-- rollback ALTER TABLE "public"."user" DROP CONSTRAINT "pk_user";\n',
    },
  ];
  return { read: async () => changesets };
}

/** Изменённый черновик: GUEST между значениями, optional is_active, Order. */
function changedSource(requiredIsActive = false): ModelSource {
  return {
    files: [
      {
        name: 'case/model.proto',
        package: 'case',
        messages: [
          { name: 'UserId', fullName: 'case.UserId', line: 1, fields: [{ name: 'value', number: 1, label: 'LABEL_OPTIONAL', type: 'TYPE_STRING', inOneof: false, line: 1 }] },
          { name: 'OrderId', fullName: 'case.OrderId', line: 15, fields: [{ name: 'value', number: 1, label: 'LABEL_OPTIONAL', type: 'TYPE_STRING', inOneof: false, line: 15 }] },
          {
            name: 'User', fullName: 'case.User', line: 3,
            fields: [
              { name: 'id', number: 1, label: 'LABEL_OPTIONAL', type: 'TYPE_MESSAGE', typeName: '.case.UserId', inOneof: false, line: 4 },
              { name: 'email', number: 2, label: 'LABEL_OPTIONAL', type: 'TYPE_STRING', inOneof: false, line: 5 },
              { name: 'role', number: 3, label: 'LABEL_OPTIONAL', type: 'TYPE_ENUM', typeName: '.case.Role', inOneof: false, line: 6 },
              requiredIsActive
                ? { name: 'is_active', number: 4, label: 'LABEL_OPTIONAL', type: 'TYPE_BOOL', inOneof: false, line: 7 }
                : { name: 'is_active', number: 4, label: 'LABEL_OPTIONAL', type: 'TYPE_BOOL', proto3Optional: true, inOneof: true, line: 7 },
            ],
          },
          {
            name: 'Order', fullName: 'case.Order', line: 17,
            fields: [
              { name: 'id', number: 1, label: 'LABEL_OPTIONAL', type: 'TYPE_MESSAGE', typeName: '.case.OrderId', inOneof: false, line: 18 },
              { name: 'amount', number: 2, label: 'LABEL_OPTIONAL', type: 'TYPE_INT32', inOneof: false, line: 19 },
              { name: 'user_id', number: 3, label: 'LABEL_OPTIONAL', type: 'TYPE_MESSAGE', typeName: '.case.UserId', inOneof: false, line: 20 },
            ],
          },
        ],
        enums: [
          {
            name: 'Role', fullName: 'case.Role', line: 2,
            values: [
              { name: 'ROLE_UNSPECIFIED', number: 0 },
              { name: 'ROLE_ADMIN', number: 1 },
              { name: 'ROLE_GUEST', number: 2 },
              { name: 'ROLE_USER', number: 3 },
            ],
          },
        ],
      },
    ],
  };
}

test('задан базовый комплект: записаны только дополнения и дополнения mapping', async () => {
  const pgAdapter = new LiquibaseChangelogAdapter();
  const osAdapter = new OpensearchIndexAdapter();
  const writer = recordingWriter();
  const useCase = new ApplyDataOutputUseCase({
    modelReader: fakeModelReader({ kind: 'module', source: changedSource() }),
    resultWriter: writer,
    clock: fixedClock(),
    baseKitSource: fakeBaseKitSource(),
    postgresqlAdapter: pgAdapter,
    opensearchAdapter: osAdapter,
  });

  const output = await useCase.execute();
  assert.equal(output.status, 'written');
  if (output.status !== 'written') return;
  assert.deepEqual(
    output.files,
    [
      'changelogs/root-changelog.xml',
      'changelogs/objects/types/Version20261209001500_update_type_role_add_value_role_guest.sql',
      'changelogs/objects/tables/Version20261209001600_create_table_order.sql',
      'changelogs/objects/tables/Version20261209001700_update_table_user_add_is_active.sql',
      'changelogs/objects/primarykeys/Version20261209001800_create_primarykey_order.sql',
      'changelogs/objects/foreignkeys/Version20261209001900_create_foreignkey_order_user_id.sql',
      'opensearch/order.json',
      'opensearch/user.json',
      'opensearch-mapping/user.json',
    ],
  );
  assert.equal(writer.written.length, 1);
});

test('обязательный Атрибут существующей Сущности: нарушения, каталог результата не изменён', async () => {
  const writer = recordingWriter();
  // is_active без optional — синтетический oneof снят фабрикой.
  const source = changedSource(true);
  const useCase = new ApplyDataOutputUseCase({
    modelReader: fakeModelReader({ kind: 'module', source }),
    resultWriter: writer,
    clock: fixedClock(),
    baseKitSource: fakeBaseKitSource(),
    postgresqlAdapter: recordingPgAdapter(),
    opensearchAdapter: fakeOsAdapter,
  });

  const output = await useCase.execute();
  assert.equal(output.status, 'violations');
  if (output.status !== 'violations') return;
  assert.match(output.violations[0].message, /новый Атрибут is_active Сущности User обязателен/);
  assert.equal(output.violations[0].line, 7);
  assert.equal(writer.written.length, 0, 'каталог результата не изменён');
});

test('черновик не отличается от базового комплекта: код 1, файлов не записано', async () => {
  const writer = recordingWriter();
  const source: ModelSource = {
    files: [
      {
        name: 'case/model.proto',
        package: 'case',
        messages: [
          { name: 'UserId', fullName: 'case.UserId', line: 1, fields: [{ name: 'value', number: 1, label: 'LABEL_OPTIONAL', type: 'TYPE_STRING', inOneof: false, line: 1 }] },
          {
            name: 'User', fullName: 'case.User', line: 3,
            fields: [
              { name: 'id', number: 1, label: 'LABEL_OPTIONAL', type: 'TYPE_MESSAGE', typeName: '.case.UserId', inOneof: false, line: 4 },
              { name: 'email', number: 2, label: 'LABEL_OPTIONAL', type: 'TYPE_STRING', inOneof: false, line: 5 },
              { name: 'role', number: 3, label: 'LABEL_OPTIONAL', type: 'TYPE_ENUM', typeName: '.case.Role', inOneof: false, line: 6 },
            ],
          },
        ],
        enums: [
          {
            name: 'Role', fullName: 'case.Role', line: 2,
            values: [
              { name: 'ROLE_UNSPECIFIED', number: 0 },
              { name: 'ROLE_ADMIN', number: 1 },
              { name: 'ROLE_USER', number: 2 },
            ],
          },
        ],
      },
    ],
  };
  const useCase = new ApplyDataOutputUseCase({
    modelReader: fakeModelReader({ kind: 'module', source }),
    resultWriter: writer,
    clock: fixedClock(),
    baseKitSource: fakeBaseKitSource(),
    postgresqlAdapter: recordingPgAdapter(),
    opensearchAdapter: fakeOsAdapter,
  });

  const output = await useCase.execute();
  assert.equal(output.status, 'no-additions');
  assert.equal(writer.written.length, 0);
});

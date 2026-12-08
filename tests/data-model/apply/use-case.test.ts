// Задача 1.2: сценарий на фейковых портах — с фиксированными часами сценарий
// передаёт адаптеру реляционной цели базовую отметку; при нарушениях порт
// записи не вызывается; при чистой модели результат создан для каждой цели.

import test from 'node:test';
import assert from 'node:assert/strict';
import { ApplyDataOutputUseCase } from '../../../src/data-model/apply/application/apply-data-output-use-case.ts';
import type {
  Clock,
  OpensearchTargetAdapter,
  PostgresqlTargetAdapter,
  ResultFile,
  ResultWriter,
} from '../../../src/data-model/apply/application/contracts.ts';
import type {
  ConfigReadResult,
  ConfigReader,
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

function bothTargetsConfig(): ConfigReader {
  return {
    read: async (): Promise<ConfigReadResult> => ({
      config: { postgresql: { schema: 'public' }, opensearch: { indexPrefix: '' } },
      violations: [],
    }),
  };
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
    configReader: bothTargetsConfig(),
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
    configReader: bothTargetsConfig(),
    resultWriter: recordingWriter(),
    clock: fixedClock(),
    postgresqlAdapter: pgAdapter,
    opensearchAdapter: fakeOsAdapter,
  });

  const output = await useCase.execute();
  assert.equal(output.status, 'written');
  assert.deepEqual(pgAdapter.timestamps, ['20261209001500']);
});

test('чистая модель: результат создан для каждой цели', async () => {
  const writer = recordingWriter();
  const useCase = new ApplyDataOutputUseCase({
    modelReader: fakeModelReader({ kind: 'module', source: cleanSource() }),
    configReader: bothTargetsConfig(),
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

test('одна цель в конфигурации — результат только для неё', async () => {
  const pgAdapter = recordingPgAdapter();
  const writer = recordingWriter();
  const useCase = new ApplyDataOutputUseCase({
    modelReader: fakeModelReader({ kind: 'module', source: cleanSource() }),
    configReader: {
      read: async (): Promise<ConfigReadResult> => ({
        config: { postgresql: { schema: 'app' } },
        violations: [],
      }),
    },
    resultWriter: writer,
    clock: fixedClock(),
    postgresqlAdapter: pgAdapter,
    opensearchAdapter: fakeOsAdapter,
  });

  const output = await useCase.execute();
  assert.equal(output.status, 'written');
  assert.deepEqual(output.files, ['changelogs/objects/tables/example.sql']);
  assert.deepEqual(pgAdapter.schemas, ['app']);
  assert.equal(writer.written.length, 1);
});

test('пустой модуль: статус empty, записи нет', async () => {
  const writer = recordingWriter();
  const useCase = new ApplyDataOutputUseCase({
    modelReader: fakeModelReader({ kind: 'empty' }),
    configReader: bothTargetsConfig(),
    resultWriter: writer,
    clock: fixedClock(),
  });

  const output = await useCase.execute();
  assert.equal(output.status, 'empty');
  assert.equal(writer.written.length, 0);
});

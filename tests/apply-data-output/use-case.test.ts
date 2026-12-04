// Задача 4.1: сценарий на фейковых портах — при нарушениях порт записи
// не вызывается, при чистой модели результат создан для каждой цели.

import test from 'node:test';
import assert from 'node:assert/strict';
import { ApplyDataOutputUseCase } from '../../src/apply-data-output/application/apply-data-output-use-case.ts';
import type {
  ConfigReadResult,
  ConfigReader,
  ModelReadResult,
  ModelReader,
} from '../../src/data-model/application/contracts.ts';
import type { ResultFile, ResultWriter } from '../../src/apply-data-output/application/contracts.ts';
import { LiquibaseChangelogAdapter } from '../../src/apply-data-output/infrastructure/liquibase/adapter.ts';
import { OpensearchIndexAdapter } from '../../src/apply-data-output/infrastructure/opensearch/adapter.ts';
import type { ModelSource } from '../../src/data-model/domain/source.ts';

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

function recordingWriter(): ResultWriter & { written: readonly (readonly ResultFile[])[] } {
  const written: readonly (readonly ResultFile[])[] = [];
  return {
    written,
    write: async (files) => {
      (written as (readonly ResultFile[])[]).push(files);
    },
  };
}

test('при нарушениях порт записи не вызывается', async () => {
  const writer = recordingWriter();
  const useCase = new ApplyDataOutputUseCase({
    modelReader: fakeModelReader({ kind: 'module', source: violatingSource() }),
    configReader: bothTargetsConfig(),
    resultWriter: writer,
    postgresqlAdapter: new LiquibaseChangelogAdapter(),
    opensearchAdapter: new OpensearchIndexAdapter(),
  });

  const output = await useCase.execute();
  assert.equal(output.status, 'violations');
  assert.equal(writer.written.length, 0, 'порт записи не вызван');
});

test('чистая модель: результат создан для каждой цели', async () => {
  const writer = recordingWriter();
  const useCase = new ApplyDataOutputUseCase({
    modelReader: fakeModelReader({ kind: 'module', source: cleanSource() }),
    configReader: bothTargetsConfig(),
    resultWriter: writer,
    postgresqlAdapter: new LiquibaseChangelogAdapter(),
    opensearchAdapter: new OpensearchIndexAdapter(),
  });

  const output = await useCase.execute();
  assert.equal(output.status, 'written');
  assert.deepEqual(output.files, ['postgresql/changelog.yaml', 'opensearch/doc.json']);
  assert.equal(writer.written.length, 1);
});

test('одна цель в конфигурации — результат только для неё', async () => {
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
    postgresqlAdapter: new LiquibaseChangelogAdapter(),
    opensearchAdapter: new OpensearchIndexAdapter(),
  });

  const output = await useCase.execute();
  assert.equal(output.status, 'written');
  assert.deepEqual(output.files, ['postgresql/changelog.yaml']);
  assert.match(writer.written[0][0].content, /"schemaName": "app"/);
});

test('пустой модуль: статус empty, записи нет', async () => {
  const writer = recordingWriter();
  const useCase = new ApplyDataOutputUseCase({
    modelReader: fakeModelReader({ kind: 'empty' }),
    configReader: bothTargetsConfig(),
    resultWriter: writer,
  });

  const output = await useCase.execute();
  assert.equal(output.status, 'empty');
  assert.equal(writer.written.length, 0);
});

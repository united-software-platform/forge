// Задача 3.2: сценарий на подменных портах — нарушения модели и конфигурации
// возвращаются, не обращаясь к читателю цели; пустой черновик сверяется;
// ошибка читателя выходит как EnvironmentError.

import test from 'node:test';
import assert from 'node:assert/strict';
import { VerifyModelUseCase } from '../../src/db-model-verification/application/verify-model-use-case.ts';
import type {
  DraftImageBuilder,
  ReportWriter,
  TargetConnection,
  TargetSchemaReader,
  VerificationInput,
  VerificationTarget,
} from '../../src/db-model-verification/application/contracts.ts';
import type {
  ConfigReadResult,
  ConfigReader,
  ModelReadResult,
  ModelReader,
} from '../../src/data-model/application/contracts.ts';
import { EnvironmentError } from '../../src/data-model/application/errors.ts';
import type { DomainModel } from '../../src/data-model/domain/model.ts';
import type { ModelSource } from '../../src/data-model/domain/source.ts';
import type { Difference } from '../../src/db-model-verification/domain/difference.ts';
import type { TargetImage } from '../../src/db-model-verification/domain/image.ts';

const INPUT: VerificationInput = {
  target: 'postgresql',
  host: '127.0.0.1',
  port: 5432,
  user: 'postgres',
  password: 'secret',
  database: 'check',
};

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

function modelReader(result: ModelReadResult): ModelReader {
  return { read: async () => result };
}

function configReader(result: ConfigReadResult): ConfigReader {
  return { read: async () => result };
}

const bothTargetsConfig = configReader({
  config: { postgresql: { schema: 'public' }, opensearch: { indexPrefix: '' } },
  violations: [],
});

function emptyImage(): TargetImage {
  return { entities: [], enumTypes: [] };
}

function stubBuilder(): DraftImageBuilder {
  return { build: (_model: DomainModel, _target: VerificationTarget) => emptyImage() };
}

function countingReader(
  image: TargetImage,
): TargetSchemaReader & { reads: readonly TargetConnection[] } {
  const reads: TargetConnection[] = [];
  return {
    reads,
    read: async (connection: TargetConnection) => {
      reads.push(connection);
      return image;
    },
  };
}

function failingReader(error: Error): TargetSchemaReader {
  return {
    read: async () => {
      throw error;
    },
  };
}

function recordingWriter(): ReportWriter & { reports: readonly { target: VerificationTarget; differences: readonly Difference[] }[] } {
  const reports: { target: VerificationTarget; differences: readonly Difference[] }[] = [];
  return {
    reports,
    write: (target, differences) => {
      reports.push({ target, differences });
    },
  };
}

test('нарушения модели возвращаются, читатель цели не вызывается', async () => {
  const reader = countingReader(emptyImage());
  const writer = recordingWriter();
  const useCase = new VerifyModelUseCase({
    modelReader: modelReader({ kind: 'module', source: violatingSource() }),
    configReader: bothTargetsConfig,
    draftImageBuilder: stubBuilder(),
    targetSchemaReader: reader,
    reportWriter: writer,
  });

  const output = await useCase.execute(INPUT);
  assert.equal(output.status, 'violations');
  assert.match(output.violations[0].message, /вне словаря/);
  assert.equal(reader.reads.length, 0, 'читатель цели не вызван');
  assert.equal(writer.reports.length, 0, 'отчёт не выводился');
});

test('нарушения конфигурации возвращаются, читатель цели не вызывается', async () => {
  const reader = countingReader(emptyImage());
  const useCase = new VerifyModelUseCase({
    modelReader: modelReader({ kind: 'module', source: cleanSource() }),
    configReader: configReader({
      violations: [{ file: 'forge.yaml', line: 3, message: 'неизвестный ключ конфигурации: extraneous (допустим только targets)' }],
    }),
    draftImageBuilder: stubBuilder(),
    targetSchemaReader: reader,
    reportWriter: recordingWriter(),
  });

  const output = await useCase.execute(INPUT);
  assert.equal(output.status, 'violations');
  assert.equal(reader.reads.length, 0, 'читатель цели не вызван');
});

test('цель без записи в конфигурации — нарушение с кодом 2', async () => {
  const reader = countingReader(emptyImage());
  const useCase = new VerifyModelUseCase({
    modelReader: modelReader({ kind: 'module', source: cleanSource() }),
    configReader: configReader({ config: { postgresql: { schema: 'public' } }, violations: [] }),
    draftImageBuilder: stubBuilder(),
    targetSchemaReader: reader,
    reportWriter: recordingWriter(),
  });

  const output = await useCase.execute({ ...INPUT, target: 'opensearch' });
  assert.equal(output.status, 'violations');
  assert.match(output.violations[0].message, /opensearch не настроена/);
  assert.equal(reader.reads.length, 0);
});

test('пустой черновик даёт пустой ожидаемый образ и сверяется', async () => {
  const reader = countingReader(emptyImage());
  const writer = recordingWriter();
  const useCase = new VerifyModelUseCase({
    modelReader: modelReader({ kind: 'empty' }),
    configReader: bothTargetsConfig,
    draftImageBuilder: stubBuilder(),
    targetSchemaReader: reader,
    reportWriter: writer,
  });

  const output = await useCase.execute(INPUT);
  assert.equal(output.status, 'matches');
  assert.equal(reader.reads.length, 1, 'сверка дошла до базы данных');
  assert.deepEqual(writer.reports, [{ target: 'postgresql', differences: [] }]);
});

test('пустой черновик против непустой базы — расхождения', async () => {
  const image: TargetImage = {
    entities: [{ name: 'customer', attributes: [] }],
    enumTypes: [],
  };
  const useCase = new VerifyModelUseCase({
    modelReader: modelReader({ kind: 'empty' }),
    configReader: bothTargetsConfig,
    draftImageBuilder: stubBuilder(),
    targetSchemaReader: countingReader(image),
    reportWriter: recordingWriter(),
  });

  const output = await useCase.execute(INPUT);
  assert.equal(output.status, 'differences');
  assert.deepEqual(
    output.differences.map((d) => [d.kind, d.object]),
    [['entityExtra', 'customer']],
  );
});

test('подключение собирается из входа и конфигурации', async () => {
  const reader = countingReader(emptyImage());
  const useCase = new VerifyModelUseCase({
    modelReader: modelReader({ kind: 'empty' }),
    configReader: bothTargetsConfig,
    draftImageBuilder: stubBuilder(),
    targetSchemaReader: reader,
    reportWriter: recordingWriter(),
  });

  await useCase.execute(INPUT);
  assert.deepEqual(reader.reads[0], {
    kind: 'postgresql',
    host: '127.0.0.1',
    port: 5432,
    user: 'postgres',
    password: 'secret',
    database: 'check',
    schema: 'public',
  });

  await useCase.execute({ ...INPUT, target: 'opensearch', host: '127.0.0.1', port: 9200, user: 'admin', database: undefined });
  assert.deepEqual(reader.reads[1], {
    kind: 'opensearch',
    host: '127.0.0.1',
    port: 9200,
    user: 'admin',
    password: 'secret',
    indexPrefix: '',
  });
});

test('аргумент префикса важнее конфигурации', async () => {
  const reader = countingReader(emptyImage());
  const useCase = new VerifyModelUseCase({
    modelReader: modelReader({ kind: 'empty' }),
    configReader: configReader({
      config: { opensearch: { indexPrefix: 'forge_' } },
      violations: [],
    }),
    draftImageBuilder: stubBuilder(),
    targetSchemaReader: reader,
    reportWriter: recordingWriter(),
  });

  await useCase.execute({ ...INPUT, target: 'opensearch', indexPrefix: 'check_' });
  assert.deepEqual(
    (reader.reads[0] as { indexPrefix: string }).indexPrefix,
    'check_',
  );
});

test('ошибка читателя выходит как EnvironmentError', async () => {
  const useCase = new VerifyModelUseCase({
    modelReader: modelReader({ kind: 'empty' }),
    configReader: bothTargetsConfig,
    draftImageBuilder: stubBuilder(),
    targetSchemaReader: failingReader(new Error('connect ECONNREFUSED')),
    reportWriter: recordingWriter(),
  });

  await assert.rejects(
    useCase.execute(INPUT),
    (error: unknown) => {
      assert.ok(error instanceof EnvironmentError);
      assert.match(error.message, /не удалось прочитать схему БД цели postgresql.*ECONNREFUSED/);
      return true;
    },
  );
});

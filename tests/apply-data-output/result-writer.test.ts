// Задача 4.6: каталог результата — запись, перезапись, удаление устаревших
// файлов; при нарушениях каталог не меняется.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DirectoryResultWriter } from '../../src/apply-data-output/infrastructure/result-writer.ts';
import { ApplyDataOutputUseCase } from '../../src/apply-data-output/application/apply-data-output-use-case.ts';
import type { ModelReader, ModelReadResult } from '../../src/data-model/application/contracts.ts';
import { LiquibaseChangelogAdapter } from '../../src/apply-data-output/infrastructure/liquibase/adapter.ts';
import { OpensearchIndexAdapter } from '../../src/apply-data-output/infrastructure/opensearch/adapter.ts';
import type { ModelSource } from '../../src/data-model/domain/source.ts';

function sourceWithEntities(names: string[]): ModelSource {
  return {
    files: [
      {
        name: 'case/model.proto',
        package: 'case',
        messages: [
          ...names.map((name) => ({
            name: `${name}Id`, fullName: `case.${name}Id`, line: 1,
            fields: [{ name: 'value', number: 1, label: 'LABEL_OPTIONAL', type: 'TYPE_STRING', inOneof: false, line: 1 }],
          })),
          ...names.map((name, index) => ({
            name, fullName: `case.${name}`, line: index + 2,
            fields: [
              { name: 'id', number: 1, label: 'LABEL_OPTIONAL', type: 'TYPE_MESSAGE', typeName: `.case.${name}Id`, inOneof: false, line: index + 2 },
              { name: 'title', number: 2, label: 'LABEL_OPTIONAL', type: 'TYPE_STRING', inOneof: false, line: index + 2 },
            ],
          })),
        ],
        enums: [],
      },
    ],
  };
}

async function tempProject(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'forge-result-'));
}

test('запись создаёт файлы, повторная запись перезаписывает', async () => {
  const project = await tempProject();
  const writer = new DirectoryResultWriter(project);

  await writer.write([
    { path: 'postgresql/changelog.yaml', content: 'a' },
    { path: 'opensearch/doc.json', content: 'b' },
  ]);
  await writer.write([
    { path: 'postgresql/changelog.yaml', content: 'a2' },
    { path: 'opensearch/doc.json', content: 'b' },
  ]);

  assert.equal(await readFile(join(project, 'apply-data/postgresql/changelog.yaml'), 'utf8'), 'a2');
  assert.equal(await readFile(join(project, 'apply-data/opensearch/doc.json'), 'utf8'), 'b');
});

test('после удаления Сущности файл её индекса исчезает', async () => {
  const project = await tempProject();
  const reader = (names: string[]): ModelReader => ({
    read: async (): Promise<ModelReadResult> => ({ kind: 'module', source: sourceWithEntities(names) }),
  });
  const configReader = {
    read: async () => ({
      config: { opensearch: { indexPrefix: '' } },
      violations: [],
    }),
  };

  const withBoth = new ApplyDataOutputUseCase({
    modelReader: reader(['Doc', 'Note']),
    configReader,
    resultWriter: new DirectoryResultWriter(project),
    opensearchAdapter: new OpensearchIndexAdapter(),
  });
  assert.equal((await withBoth.execute()).status, 'written');
  assert.deepEqual(await readdir(join(project, 'apply-data/opensearch')), ['doc.json', 'note.json']);

  const withoutNote = new ApplyDataOutputUseCase({
    modelReader: reader(['Doc']),
    configReader,
    resultWriter: new DirectoryResultWriter(project),
    opensearchAdapter: new OpensearchIndexAdapter(),
  });
  assert.equal((await withoutNote.execute()).status, 'written');
  assert.deepEqual(await readdir(join(project, 'apply-data/opensearch')), ['doc.json']);
});

test('при нарушениях каталог не меняется', async () => {
  const project = await tempProject();
  await mkdir(join(project, 'apply-data/opensearch'), { recursive: true });
  await writeFile(join(project, 'apply-data/opensearch/doc.json'), 'keep', 'utf8');

  const violating: ModelSource = {
    files: [
      {
        name: 'case/model.proto',
        package: 'case',
        messages: [
          {
            name: 'DocId', fullName: 'case.DocId', line: 1,
            fields: [{ name: 'value', number: 1, label: 'LABEL_OPTIONAL', type: 'TYPE_STRING', inOneof: false, line: 1 }],
          },
          {
            name: 'Doc', fullName: 'case.Doc', line: 2,
            fields: [
              { name: 'id', number: 1, label: 'LABEL_OPTIONAL', type: 'TYPE_MESSAGE', typeName: '.case.DocId', inOneof: false, line: 3 },
              { name: 'count', number: 2, label: 'LABEL_OPTIONAL', type: 'TYPE_UINT32', inOneof: false, line: 4 },
            ],
          },
        ],
        enums: [],
      },
    ],
  };

  const useCase = new ApplyDataOutputUseCase({
    modelReader: { read: async () => ({ kind: 'module', source: violating }) },
    configReader: {
      read: async () => ({
        config: { postgresql: { schema: 'public' } },
        violations: [],
      }),
    },
    resultWriter: new DirectoryResultWriter(project),
    postgresqlAdapter: new LiquibaseChangelogAdapter(),
  });

  const output = await useCase.execute();
  assert.equal(output.status, 'violations');
  assert.equal(await readFile(join(project, 'apply-data/opensearch/doc.json'), 'utf8'), 'keep');
  const postgresqlExists = await readdir(join(project, 'apply-data')).then(
    (entries) => entries.includes('postgresql'),
    () => false,
  );
  assert.equal(postgresqlExists, false, 'новых файлов не появилось');
});

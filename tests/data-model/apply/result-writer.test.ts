// Задача 1.1: каталог результата — запись и перезапись changelogs/, удаление
// устаревших файлов прежней раскладки и опустевших каталогов; при нарушениях
// каталог не меняется. Код result-writer.ts не меняется. Конфигурации целей
// нет: обе цели выводятся всегда, «Файл на каждую Сущность» — без префикса.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DirectoryResultWriter } from '../../../src/data-model/apply/infrastructure/result-writer.ts';
import { ApplyDataOutputUseCase } from '../../../src/data-model/apply/application/apply-data-output-use-case.ts';
import type { ModelReader, ModelReadResult } from '../../../src/data-model/index.ts';
import { OpensearchIndexAdapter } from '../../../src/data-model/apply/infrastructure/opensearch/adapter.ts';
import { LiquibaseChangelogAdapter } from '../../../src/data-model/apply/infrastructure/liquibase/adapter.ts';
import type { ModelSource } from '../../../src/data-model/index.ts';

/** Часы, стоящие на 2026-12-09 00:15 UTC. */
const fixedClock = { now: () => new Date('2026-12-09T00:15:00Z') };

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

test('запись создаёт changelogs/, повторная запись перезаписывает', async () => {
  const project = await tempProject();
  const writer = new DirectoryResultWriter(project);

  await writer.write([
    { path: 'changelogs/root-changelog.xml', content: 'a' },
    { path: 'changelogs/objects/tables/example.sql', content: 'b' },
    { path: 'opensearch/doc.json', content: 'c' },
  ]);
  await writer.write([
    { path: 'changelogs/root-changelog.xml', content: 'a2' },
    { path: 'changelogs/objects/tables/example.sql', content: 'b2' },
    { path: 'opensearch/doc.json', content: 'c' },
  ]);

  assert.equal(await readFile(join(project, 'apply-data/changelogs/root-changelog.xml'), 'utf8'), 'a2');
  assert.equal(await readFile(join(project, 'apply-data/changelogs/objects/tables/example.sql'), 'utf8'), 'b2');
  assert.equal(await readFile(join(project, 'apply-data/opensearch/doc.json'), 'utf8'), 'c');
});

test('файл прежней раскладки postgresql удаляется вместе с каталогом', async () => {
  const project = await tempProject();
  await mkdir(join(project, 'apply-data/postgresql'), { recursive: true });
  await writeFile(join(project, 'apply-data/postgresql/changelog.yaml'), 'прежний вывод', 'utf8');
  const writer = new DirectoryResultWriter(project);

  await writer.write([
    { path: 'changelogs/root-changelog.xml', content: 'a' },
    { path: 'changelogs/objects/tables/example.sql', content: 'b' },
    { path: 'opensearch/doc.json', content: 'c' },
  ]);

  const entries = await readdir(join(project, 'apply-data'));
  assert.deepEqual([...entries].sort(), ['changelogs', 'opensearch']);
  const objects = await readdir(join(project, 'apply-data/changelogs/objects/tables'));
  assert.deepEqual(objects, ['example.sql']);
});

test('Файл на каждую Сущность: три Сущности — три файла Index JSON без префикса', async () => {
  const project = await tempProject();
  const reader = (names: string[]): ModelReader => ({
    read: async (): Promise<ModelReadResult> => ({ kind: 'module', source: sourceWithEntities(names) }),
  });

  const withBoth = new ApplyDataOutputUseCase({
    modelReader: reader(['Doc', 'Note', 'Card']),
    resultWriter: new DirectoryResultWriter(project),
    clock: fixedClock,
    opensearchAdapter: new OpensearchIndexAdapter(),
  });
  assert.equal((await withBoth.execute()).status, 'written');
  assert.deepEqual(
    (await readdir(join(project, 'apply-data/opensearch'))).sort(),
    ['card.json', 'doc.json', 'note.json'],
  );
});

test('после удаления Сущности файл её индекса исчезает', async () => {
  const project = await tempProject();
  const reader = (names: string[]): ModelReader => ({
    read: async (): Promise<ModelReadResult> => ({ kind: 'module', source: sourceWithEntities(names) }),
  });

  const withBoth = new ApplyDataOutputUseCase({
    modelReader: reader(['Doc', 'Note']),
    resultWriter: new DirectoryResultWriter(project),
    clock: fixedClock,
    opensearchAdapter: new OpensearchIndexAdapter(),
  });
  assert.equal((await withBoth.execute()).status, 'written');
  assert.deepEqual(await readdir(join(project, 'apply-data/opensearch')), ['doc.json', 'note.json']);

  const withoutNote = new ApplyDataOutputUseCase({
    modelReader: reader(['Doc']),
    resultWriter: new DirectoryResultWriter(project),
    clock: fixedClock,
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
    resultWriter: new DirectoryResultWriter(project),
    clock: fixedClock,
    postgresqlAdapter: new LiquibaseChangelogAdapter(),
  });

  const output = await useCase.execute();
  assert.equal(output.status, 'violations');
  assert.equal(await readFile(join(project, 'apply-data/opensearch/doc.json'), 'utf8'), 'keep');
  const entries = await readdir(join(project, 'apply-data'));
  assert.deepEqual(entries, ['opensearch'], 'новых файлов не появилось');
});

// Задачи 2.1, 2.3 и 2.4: имена файлов changeset из требования «Имя файла
// changeset» и корневой XML с includeAll в порядке зависимостей; вывод учебного
// проекта совпадает с эталоном байт в байт, повторный вывод идентичен,
// переупорядоченная модель даёт те же файлы.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createModelReader, buildModel } from '../../../src/data-model/index.ts';
import type { DomainModel } from '../../../src/data-model/index.ts';
import { LiquibaseChangelogAdapter } from '../../../src/data-model/apply/infrastructure/liquibase/adapter.ts';
import { OpensearchIndexAdapter } from '../../../src/data-model/apply/infrastructure/opensearch/adapter.ts';
import { VersionTimestamp } from '../../../src/data-model/apply/index.ts';

const testsDir = import.meta.dirname;

/** Базовая отметка эталона учебного проекта: 2026-12-09 00:15 UTC. */
function baseStamp(): VersionTimestamp {
  return VersionTimestamp.fromInstant(new Date('2026-12-09T00:15:00Z'));
}

async function renderedModel(projectDir: string) {
  const read = await createModelReader(projectDir).read();
  assert.equal(read.kind, 'module');
  if (read.kind !== 'module') throw new Error('unreachable');
  const { model, violations } = buildModel(read.source);
  assert.deepEqual(violations, []);
  return model;
}

test('учебный проект: корень и шесть файлов SQL с именами из требования', async () => {
  const model = await renderedModel(join(testsDir, '../../support/project'));
  const adapter = new LiquibaseChangelogAdapter();

  const files = adapter.render(model, { schema: 'public' }, baseStamp());
  assert.deepEqual(
    files.map((f) => f.path),
    [
      'changelogs/root-changelog.xml',
      'changelogs/objects/types/Version20261209001500_create_type_order_status.sql',
      'changelogs/objects/tables/Version20261209001600_create_table_customer.sql',
      'changelogs/objects/tables/Version20261209001700_create_table_order.sql',
      'changelogs/objects/primarykeys/Version20261209001800_create_primarykey_customer.sql',
      'changelogs/objects/primarykeys/Version20261209001900_create_primarykey_order.sql',
      'changelogs/objects/foreignkeys/Version20261209002000_create_foreignkey_order_customer_id.sql',
    ],
  );
});

test('корень: includeAll в порядке types, tables, primarykeys, foreignkeys', async () => {
  const model = await renderedModel(join(testsDir, '../../support/project'));
  const adapter = new LiquibaseChangelogAdapter();

  const root = adapter.render(model, { schema: 'public' }, baseStamp())[0];
  assert.equal(root.path, 'changelogs/root-changelog.xml');
  const positions = ['objects/types', 'objects/tables', 'objects/primarykeys', 'objects/foreignkeys'].map(
    (dir) => root.content.indexOf(dir),
  );
  assert.deepEqual(
    positions.map((position) => position >= 0),
    [true, true, true, true],
    'все четыре каталога подключены',
  );
  assert.deepEqual(
    [...positions].sort((a, b) => a - b),
    positions,
    'порядок includeAll — по зависимостям',
  );
  assert.match(root.content, /relativeToChangelogFile="true"/);
  assert.doesNotMatch(root.content, /DOCTYPE/);
});

test('модель без перечислений: каталога types нет и корень его не подключает', () => {
  const model: DomainModel = {
    entities: [
      {
        name: 'Doc',
        attributes: [
          { name: 'id', type: { kind: 'identifier', idMessageFullName: 'case.DocId' }, optional: false },
          { name: 'title', type: { kind: 'scalar', scalar: 'string' }, optional: false },
        ],
      },
    ],
    enums: [],
  };
  const adapter = new LiquibaseChangelogAdapter();

  const files = adapter.render(model, { schema: 'public' }, baseStamp());
  assert.equal(files.some((f) => f.path.includes('/types/')), false);
  assert.equal(files[0].content.includes('objects/types'), false);
});

test('вывод учебного проекта совпадает с эталоном байт в байт', async () => {
  const model = await renderedModel(join(testsDir, '../../support/project'));
  const adapter = new LiquibaseChangelogAdapter();

  const first = adapter.render(model, { schema: 'public' }, baseStamp());
  for (const file of first) {
    const expected = await readFile(
      join(testsDir, '../../support/project/expected', file.path),
      'utf8',
    );
    assert.equal(file.content, expected, file.path);
  }

  const second = adapter.render(model, { schema: 'public' }, baseStamp());
  assert.deepEqual(second, first, 'повторный вывод идентичен');
});

test('переупорядоченная модель даёт те же файлы', async () => {
  const straight = await renderedModel(join(testsDir, '../../support/project'));
  const reordered = await renderedModel(join(testsDir, 'cases/reordered'));
  const adapter = new LiquibaseChangelogAdapter();

  const a = adapter.render(straight, { schema: 'public' }, baseStamp());
  const b = adapter.render(reordered, { schema: 'public' }, baseStamp());
  assert.deepEqual(a, b);
});

test('Index JSON: файл на каждую Сущность, совпадение с эталоном байт в байт', async () => {
  const model = await renderedModel(join(testsDir, '../../support/project'));
  const adapter = new OpensearchIndexAdapter();

  const first = adapter.render(model, { indexPrefix: '' });
  assert.deepEqual(
    first.map((f) => f.path),
    ['opensearch/customer.json', 'opensearch/order.json'],
  );

  for (const file of first) {
    const expected = await readFile(join(testsDir, '../../support/project/expected', file.path), 'utf8');
    assert.equal(file.content, expected, file.path);
  }

  const second = adapter.render(model, { indexPrefix: '' });
  assert.deepEqual(second, first, 'повторный вывод идентичен');
});

test('Index JSON: имя индекса из префикса цели', async () => {
  const model = await renderedModel(join(testsDir, '../../support/project'));
  const adapter = new OpensearchIndexAdapter();
  const files = adapter.render(model, { indexPrefix: 'forge_' });
  assert.deepEqual(
    files.map((f) => f.path),
    ['opensearch/forge_customer.json', 'opensearch/forge_order.json'],
  );
});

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
        fullName: 'case.Doc',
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

/** Модель с Role и User — база для дополнений сценария «Имена дополнений». */
function roleUserModel(): DomainModel {
  return {
    entities: [
      {
        name: 'User',
        fullName: 'case.User',
        attributes: [
          { name: 'id', type: { kind: 'identifier', idMessageFullName: 'case.UserId' }, optional: false },
          { name: 'email', type: { kind: 'scalar', scalar: 'string' }, optional: false },
          { name: 'role', type: { kind: 'enum', enumFullName: 'case.Role' }, optional: false },
        ],
      },
    ],
    enums: [{ name: 'Role', fullName: 'case.Role', values: ['ROLE_ADMIN', 'ROLE_GUEST', 'ROLE_USER'] }],
  };
}

/** Дополнения сценария «Имена дополнений»: GUEST между ADMIN и USER,
 *  Сущность Order, Атрибут is_active с optional Сущности User. */
function namesScenarioAdditions() {
  const model = roleUserModel();
  return {
    model,
    additions: {
      enums: [],
      enumValues: [
        { typeName: 'role', value: 'ROLE_GUEST', position: { kind: 'before' as const, ref: 'ROLE_USER' } },
      ],
      entities: [
        {
          name: 'Order',
          fullName: 'case.Order',
          attributes: [
            { name: 'id', type: { kind: 'identifier' as const, idMessageFullName: 'case.OrderId' }, optional: false },
            { name: 'amount', type: { kind: 'scalar' as const, scalar: 'int32' as const }, optional: false },
            { name: 'user_id', type: { kind: 'identifier' as const, idMessageFullName: 'case.UserId' }, optional: false },
          ],
        },
      ],
      attributes: [
        {
          entityName: 'User',
          attribute: { name: 'is_active', type: { kind: 'scalar' as const, scalar: 'bool' as const }, optional: true },
        },
      ],
      mapping: [],
    },
  };
}

test('Имена дополнений: update_type, create_table, update_table, primarykey', () => {
  const { model, additions } = namesScenarioAdditions();
  const adapter = new LiquibaseChangelogAdapter();
  const files = adapter.render(model, { schema: 'public' }, baseStamp(), additions);
  assert.deepEqual(
    files.map((f) => f.path),
    [
      'changelogs/root-changelog.xml',
      'changelogs/objects/types/Version20261209001500_update_type_role_add_value_role_guest.sql',
      'changelogs/objects/tables/Version20261209001600_create_table_order.sql',
      'changelogs/objects/tables/Version20261209001700_update_table_user_add_is_active.sql',
      'changelogs/objects/primarykeys/Version20261209001800_create_primarykey_order.sql',
      'changelogs/objects/foreignkeys/Version20261209001900_create_foreignkey_order_user_id.sql',
    ],
  );
});

test('SQL дополнений: позиция BEFORE, IF NOT EXISTS, пустой откат, колонка без NOT NULL', () => {
  const { model, additions } = namesScenarioAdditions();
  const adapter = new LiquibaseChangelogAdapter();
  const files = adapter.render(model, { schema: 'public' }, baseStamp(), additions);
  const byPath = new Map(files.map((file) => [file.path, file.content]));

  const value = byPath.get('changelogs/objects/types/Version20261209001500_update_type_role_add_value_role_guest.sql') ?? '';
  assert.match(value, /ALTER TYPE "role" ADD VALUE IF NOT EXISTS 'ROLE_GUEST' BEFORE 'ROLE_USER';/);
  assert.match(value, /-- rollback empty/);

  const column = byPath.get('changelogs/objects/tables/Version20261209001700_update_table_user_add_is_active.sql') ?? '';
  assert.match(column, /ALTER TABLE "public"\."user" ADD COLUMN "is_active" boolean;/);
  assert.doesNotMatch(column, /NOT NULL/);
  assert.match(column, /-- rollback ALTER TABLE "public"\."user" DROP COLUMN "is_active";/);
});

test('Значение в конце перечисления — AFTER последнего', () => {
  const { model, additions } = namesScenarioAdditions();
  (additions as { enumValues: { typeName: string; value: string; position: { kind: 'before' | 'after'; ref: string } }[] }).enumValues = [
    { typeName: 'role', value: 'ROLE_MODERATOR', position: { kind: 'after' as const, ref: 'ROLE_USER' } },
  ];
  const adapter = new LiquibaseChangelogAdapter();
  const files = adapter.render(model, { schema: 'public' }, baseStamp(), additions);
  const value = files.find((file) => file.path.includes('add_value_role_moderator'))?.content ?? '';
  assert.match(value, /ADD VALUE IF NOT EXISTS 'ROLE_MODERATOR' AFTER 'ROLE_USER';/);
});

test('Дополнения mapping: файл с новыми полями в properties, только у существующих', () => {
  const model = roleUserModel();
  const adapter = new OpensearchIndexAdapter();
  const files = adapter.render(
    model,
    { indexPrefix: '' },
    {
      enums: [],
      enumValues: [],
      entities: [{ name: 'Order', fullName: 'case.Order', attributes: [] }],
      attributes: [
        {
          entityName: 'User',
          attribute: { name: 'is_active', type: { kind: 'scalar', scalar: 'bool' }, optional: true },
        },
      ],
      mapping: [
        {
          entityName: 'User',
          attributes: [{ name: 'is_active', type: { kind: 'scalar', scalar: 'bool' }, optional: true }],
        },
      ],
    },
  );
  assert.deepEqual(
    files.filter((file) => file.path.startsWith('opensearch-mapping/')).map((file) => file.path),
    ['opensearch-mapping/user.json'],
  );
  const mapping = JSON.parse(files.find((file) => file.path === 'opensearch-mapping/user.json')?.content ?? '{}');
  assert.deepEqual(Object.keys(mapping.properties), ['is_active']);
  assert.equal(files.some((file) => file.path === 'opensearch/order.json'), false, 'новая Сущность — полный Index JSON, не mapping');
});

test('Дополнения mapping без новых Атрибутов и новый черновик: файлов нет', () => {
  const model = roleUserModel();
  const adapter = new OpensearchIndexAdapter();
  assert.deepEqual(
    adapter.render(model, { indexPrefix: '' }, { enums: [], enumValues: [], entities: [], attributes: [], mapping: [] }).filter(
      (file) => file.path.startsWith('opensearch-mapping/'),
    ),
    [],
    'нет новых Атрибутов — файлов дополнений нет',
  );
  assert.deepEqual(
    adapter.render(model, { indexPrefix: '' }).filter((file) => file.path.startsWith('opensearch-mapping/')),
    [],
    'новый черновик — файлов дополнений нет',
  );
});

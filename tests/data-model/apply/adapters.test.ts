// Задачи 4.3 и 4.4: вывод учебного проекта совпадает с эталоном байт в байт,
// повторный вывод идентичен, переупорядоченная модель даёт те же файлы.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createModelReader } from '../../../src/data-model/index.ts';
import { buildModel } from '../../../src/data-model/index.ts';
import { LiquibaseChangelogAdapter } from '../../../src/data-model/apply/infrastructure/liquibase/adapter.ts';
import { OpensearchIndexAdapter } from '../../../src/data-model/apply/infrastructure/opensearch/adapter.ts';

const testsDir = import.meta.dirname;

async function renderedModel(projectDir: string) {
  const read = await createModelReader(projectDir).read();
  assert.equal(read.kind, 'module');
  if (read.kind !== 'module') throw new Error('unreachable');
  const { model, violations } = buildModel(read.source);
  assert.deepEqual(violations, []);
  return model;
}

test('changelog учебного проекта совпадает с эталоном байт в байт', async () => {
  const model = await renderedModel(join(testsDir, '../../support/project'));
  const adapter = new LiquibaseChangelogAdapter();

  const first = adapter.render(model, { schema: 'public' });
  const expected = await readFile(
    join(testsDir, '../../support/project/expected/postgresql/changelog.yaml'),
    'utf8',
  );
  assert.equal(first.length, 1);
  assert.equal(first[0].path, 'postgresql/changelog.yaml');
  assert.equal(first[0].content, expected);

  const second = adapter.render(model, { schema: 'public' });
  assert.equal(second[0].content, first[0].content, 'повторный вывод идентичен');
});

test('переупорядоченная модель даёт тот же changelog', async () => {
  const straight = await renderedModel(join(testsDir, '../../support/project'));
  const reordered = await renderedModel(join(testsDir, 'cases/reordered'));
  const adapter = new LiquibaseChangelogAdapter();

  const a = adapter.render(straight, { schema: 'public' })[0].content;
  const b = adapter.render(reordered, { schema: 'public' })[0].content;
  assert.equal(a, b);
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

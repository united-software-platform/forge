// Задача 2.3: чтение материала проекта во временном каталоге —
// сформированный черновик, проект без черновика, выведенные Данные наката
// и их отсутствие: пустой перечень, не отказ.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DirectoryProjectFiles } from '../../../src/data-model/tools/infrastructure/project-files.ts';

async function makeProject(): Promise<string> {
  const forgeRoot = await mkdtemp(join(tmpdir(), 'forge-tools-files-'));
  const project = join(forgeRoot, 'project');
  return project;
}

test('сформированный модуль: buf.yaml, forge.yaml, proto/** и vendor/** с содержимым и суммой', async () => {
  const project = await makeProject();
  await mkdir(join(project, 'proto', 'orders'), { recursive: true });
  await mkdir(join(project, 'vendor', 'googleapis', 'google', 'type'), { recursive: true });
  await writeFile(join(project, 'buf.yaml'), 'version: v2\n');
  await writeFile(join(project, 'forge.yaml'), 'targets: {}\n');
  await writeFile(join(project, 'proto', 'orders', 'model.proto'), 'syntax = "proto3";\n');
  await writeFile(join(project, 'vendor', 'googleapis', 'google', 'type', 'date.proto'), 'syntax = "proto3";\n');

  const files = new DirectoryProjectFiles({ forgeRoot: join(project, '..') });
  const draft = await files.readDraft('project');
  assert.deepEqual(
    draft.map((file) => file.path),
    ['buf.yaml', 'forge.yaml', 'proto/orders/model.proto', 'vendor/googleapis/google/type/date.proto'],
  );

  const proto = draft[2];
  assert.equal(proto.content, 'syntax = "proto3";\n');
  assert.equal(proto.size, Buffer.byteLength('syntax = "proto3";\n', 'utf8'));
  assert.equal(proto.sha256, createHash('sha256').update('syntax = "proto3";\n').digest('hex'));
});

test('проект без черновика — пустой перечень', async () => {
  const project = await makeProject();
  await mkdir(project, { recursive: true });
  const files = new DirectoryProjectFiles({ forgeRoot: join(project, '..') });
  assert.deepEqual(await files.readDraft('project'), []);
});

test('модуль без forge.yaml и vendor — только buf.yaml и proto/**', async () => {
  const project = await makeProject();
  await mkdir(join(project, 'proto'), { recursive: true });
  await writeFile(join(project, 'buf.yaml'), 'version: v2\n');
  await writeFile(join(project, 'proto', 'model.proto'), 'syntax = "proto3";\n');
  const files = new DirectoryProjectFiles({ forgeRoot: join(project, '..') });
  assert.deepEqual(
    (await files.readDraft('project')).map((file) => file.path),
    ['buf.yaml', 'proto/model.proto'],
  );
});

test('выведенные Данные наката: каждый файл apply-data/**', async () => {
  const project = await makeProject();
  await mkdir(join(project, 'apply-data', 'changelogs', 'objects'), { recursive: true });
  await mkdir(join(project, 'apply-data', 'opensearch'), { recursive: true });
  await writeFile(join(project, 'apply-data', 'changelogs', 'root-changelog.xml'), '<root/>');
  await writeFile(join(project, 'apply-data', 'changelogs', 'objects', 'Version20260101.sql'), 'SELECT 1;');
  await writeFile(join(project, 'apply-data', 'opensearch', 'order.json'), '{}');

  const files = new DirectoryProjectFiles({ forgeRoot: join(project, '..') });
  const applyData = await files.readApplyData('project');
  assert.deepEqual(
    applyData.map((file) => file.path),
    [
      'apply-data/changelogs/objects/Version20260101.sql',
      'apply-data/changelogs/root-changelog.xml',
      'apply-data/opensearch/order.json',
    ],
  );
  assert.equal(applyData[2].content, '{}');
});

test('Данных наката нет — пустой перечень, не отказ', async () => {
  const project = await makeProject();
  await mkdir(project, { recursive: true });
  const files = new DirectoryProjectFiles({ forgeRoot: join(project, '..') });
  assert.deepEqual(await files.readApplyData('project'), []);
});

// Задача 2.3: чтение материала проекта во временном каталоге —
// сформированный черновик, проект без черновика, выведенные Данные наката
// и их отсутствие: пустой перечень, не отказ. Задача 6.1 изменения
// s3-layout-4: модуль модели — без файла конфигурации целей; сценарии
// «Черновик сформирован» и «Прежний forge.yaml».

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

/** Учебный модуль: buf.yaml, файл модели по адресу пространства имён и копия date.proto. */
async function writeModule(project: string): Promise<void> {
  await mkdir(join(project, 'proto', 'experience', 'achievement_case', 'v1'), { recursive: true });
  await mkdir(join(project, 'vendor', 'googleapis', 'google', 'type'), { recursive: true });
  await writeFile(join(project, 'buf.yaml'), 'version: v2\n');
  await writeFile(join(project, 'proto', 'experience', 'achievement_case', 'v1', 'achievement_case.proto'), 'syntax = "proto3";\n');
  await writeFile(join(project, 'vendor', 'googleapis', 'google', 'type', 'date.proto'), 'syntax = "proto3";\n');
}

test('Черновик сформирован: buf.yaml, proto/** и vendor/** возвращены, содержимое каждого равно файлу на диске', async () => {
  const project = await makeProject();
  await writeModule(project);

  const files = new DirectoryProjectFiles({ forgeRoot: join(project, '..') });
  const draft = await files.readDraft('project');
  assert.deepEqual(
    draft.map((file) => file.path),
    ['buf.yaml', 'proto/experience/achievement_case/v1/achievement_case.proto', 'vendor/googleapis/google/type/date.proto'],
  );

  const proto = draft[1];
  assert.equal(proto.content, 'syntax = "proto3";\n');
  assert.equal(proto.size, Buffer.byteLength('syntax = "proto3";\n', 'utf8'));
  assert.equal(proto.sha256, createHash('sha256').update('syntax = "proto3";\n').digest('hex'));
  assert.equal(draft[0].content, 'version: v2\n', 'buf.yaml — теми же байтами');
});

test('Прежний forge.yaml: файл конфигурации целей в каталоге проекта не возвращён, прочие файлы модуля возвращены', async () => {
  const project = await makeProject();
  await writeModule(project);
  await writeFile(join(project, 'forge.yaml'), 'targets: {}\n');

  const files = new DirectoryProjectFiles({ forgeRoot: join(project, '..') });
  const draft = await files.readDraft('project');
  assert.equal(draft.some((file) => file.path === 'forge.yaml'), false, 'файл конфигурации целей не читается');
  assert.deepEqual(
    draft.map((file) => file.path),
    ['buf.yaml', 'proto/experience/achievement_case/v1/achievement_case.proto', 'vendor/googleapis/google/type/date.proto'],
  );
});

test('проект без черновика — пустой перечень', async () => {
  const project = await makeProject();
  await mkdir(project, { recursive: true });
  const files = new DirectoryProjectFiles({ forgeRoot: join(project, '..') });
  assert.deepEqual(await files.readDraft('project'), []);
});

test('модуль без vendor — только buf.yaml и proto/**', async () => {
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

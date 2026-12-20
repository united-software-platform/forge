// Задача 3.1: init — сценарии требований «Подготовка новой модели»
// и «Дата без реестра пакетов» дельты model-formation: buf.yaml, date.proto
// и файл модели пространства имён — без forge.yaml; отказ при существующем
// модуле; существующий forge.yaml не читается и не изменяется; Date
// компилируется копией из forge. Пространство имён — из записи рабочего
// каталога. Нужен buf, службы не нужны (D12).

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  AddAttributeUseCase,
  AddEntityUseCase,
  CheckModelUseCase,
  InitModelUseCase,
} from '../../../src/data-model/data-modeling/application/edit-draft.ts';
import { DraftValidatorAdapter } from '../../../src/data-model/data-modeling/infrastructure/draft-validator.ts';
import { FileModelDraftWriter } from '../../../src/data-model/data-modeling/infrastructure/file-draft-writer.ts';
import { FsProjectStateReader } from '../../../src/data-model/data-modeling/infrastructure/project-state-reader.ts';

// Временные проекты — внутри forge (git-ignored .tmp/): mise разрешает buf по cwd.
const forgeRoot = resolve(import.meta.dirname, '../../..');
const SCAFFOLD_DATE_PROTO = join(forgeRoot, 'src/data-model/data-modeling/infrastructure/scaffold/date.proto');

function toolset(project: string) {
  const validator = new DraftValidatorAdapter(project);
  const writer = new FileModelDraftWriter(project);
  const stateReader = new FsProjectStateReader(project);
  return {
    init: new InitModelUseCase({ stateReader, validator, writer }),
    addEntity: new AddEntityUseCase({ validator, writer, stateReader }),
    addAttribute: new AddAttributeUseCase({ validator, writer }),
    check: new CheckModelUseCase({ validator }),
  };
}

/** Запись рабочего каталога — идентичность модуля для init и add-*. */
async function writeRecord(project: string): Promise<void> {
  await writeFile(join(project, '.forge-work.json'), '{"model":"orders","project":"shop","changeId":"test"}\n', 'utf8');
}

async function tempProject(files: readonly { path: string; content: string }[] = []): Promise<string> {
  await mkdir(join(forgeRoot, '.tmp/scaffold'), { recursive: true });
  const dir = await mkdtemp(join(forgeRoot, '.tmp/scaffold', 'project-'));
  await writeRecord(dir);
  for (const file of files) {
    await mkdir(join(dir, file.path, '..'), { recursive: true });
    await writeFile(join(dir, file.path), file.content, 'utf8');
  }
  return dir;
}

test.after(async () => {
  await rm(join(forgeRoot, '.tmp/scaffold'), { recursive: true, force: true });
});

test('пустой проект: init создаёт buf.yaml, date.proto и файл модели', async () => {
  const project = await tempProject();

  const output = await toolset(project).init.execute();

  assert.equal(output.status, 'ok');
  // Сценарий «Пустой проект»: созданы buf.yaml, date.proto и model.proto —
  // файла forge.yaml нет.
  assert.equal(
    await readFile(join(project, 'buf.yaml'), 'utf8'),
    [
      'version: v2',
      'modules:',
      '  - path: proto',
      '  - path: vendor/googleapis',
      'lint:',
      '  use:',
      '    - MINIMAL',
      'breaking:',
      '  use:',
      '    - FILE',
      '',
    ].join('\n'),
  );
  assert.equal(existsSync(join(project, 'forge.yaml')), false, 'файла forge.yaml нет');
  // Ресурс date.proto — копия из forge, байт в байт.
  assert.equal(
    await readFile(join(project, 'vendor/googleapis/google/type/date.proto'), 'utf8'),
    await readFile(SCAFFOLD_DATE_PROTO, 'utf8'),
  );
  // Сценарий «Пустой проект»: файл модели — по адресу пространства имён записи.
  assert.equal(
    await readFile(join(project, 'proto/shop/orders/v1/orders.proto'), 'utf8'),
    'syntax = "proto3";\n\npackage shop.orders.v1;\n',
  );
});

test('модуль уже есть: init отказывает, файлы не изменены', async () => {
  const project = await tempProject([{ path: 'buf.yaml', content: 'version: v2\nmodules:\n  - path: proto\n' }]);
  const before = await readFile(join(project, 'buf.yaml'), 'utf8');

  const output = await toolset(project).init.execute();

  assert.equal(output.status, 'refused');
  assert.equal(await readFile(join(project, 'buf.yaml'), 'utf8'), before);
  assert.equal(existsSync(join(project, 'forge.yaml')), false);
  assert.equal(existsSync(join(project, 'proto')), false);
});

test('существующий forge.yaml: init не читает и не изменяет его', async () => {
  const custom = 'targets:\n  postgresql:\n    schema: billing\n';
  const project = await tempProject([{ path: 'forge.yaml', content: custom }]);

  const output = await toolset(project).init.execute();

  assert.equal(output.status, 'ok');
  // Сценарий «Существующий forge.yaml»: файл не изменён и не читается —
  // конфигурация целей упразднена.
  assert.equal(await readFile(join(project, 'forge.yaml'), 'utf8'), custom);
});

test('модуль проходит Сверку 1; Атрибут Date компилируется без реестра пакетов', async () => {
  const project = await tempProject();
  const tools = toolset(project);

  assert.equal((await tools.init.execute()).status, 'ok');
  // Сценарий «Модуль проходит Сверку 1».
  const checkAfterInit = await tools.check.execute({});
  assert.equal(checkAfterInit.status, 'ok');

  // Сценарий «Атрибут Date в новой модели»: add-entity и add-attribute Date, check — 0.
  assert.equal((await tools.addEntity.execute({ entityName: 'Customer' })).status, 'ok');
  assert.equal(
    (await tools.addAttribute.execute({
      entityName: 'Customer', attributeName: 'birth_date', typeDesignation: 'Date', optional: false,
    })).status,
    'ok',
  );
  const checkAfterDate = await tools.check.execute({});
  assert.equal(checkAfterDate.status, 'ok');

  const model = await readFile(join(project, 'proto/shop/orders/v1/orders.proto'), 'utf8');
  assert.match(model, /google\.type\.Date birth_date = 2;/);
  assert.match(model, /import "google\/type\/date\.proto";/);
});

test('init без записи рабочего каталога отказывает', async () => {
  // Сценарий «Записи нет»: tempProject пишет запись — здесь убираем её.
  const { rm } = await import('node:fs/promises');
  const project = await tempProject();
  await rm(join(project, '.forge-work.json'), { force: true });

  const output = await toolset(project).init.execute();

  assert.equal(output.status, 'refused');
  if (output.status === 'refused') {
    assert.match(output.refusals[0].message, /\.forge-work\.json/);
    assert.match(output.refusals[0].message, /open/);
  }
  assert.equal(existsSync(join(project, 'proto')), false);
});

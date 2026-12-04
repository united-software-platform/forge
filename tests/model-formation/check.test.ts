// Задача 4.1: Сверка 1 — сценарии дельты model-validation на временных модулях:
// пустой модуль, модель без нарушений, файл без пакета, ошибка компиляции,
// Сущность без id, тип вне словаря, неизвестная ссылка. Нужен buf, службы не нужны.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { BufDraftValidator } from '../../src/model-formation/infrastructure/draft-validator.ts';

// Модуль buf.yaml без vendor/googleapis: он нужен только для типа Date (D9).
const BUF_YAML = `version: v2
modules:
  - path: proto
lint:
  use:
    - MINIMAL
breaking:
  use:
    - FILE
`;

const VALID_MODEL = `syntax = "proto3";

package shop.orders;

message CustomerId {
  string value = 1;
}

message Customer {
  CustomerId id = 1;
  string name = 2;
}
`;

// Временные проекты — внутри forge (git-ignored .tmp/): mise разрешает
// закреплённый buf по cwd запускаемого процесса (D12).
const forgeRoot = resolve(import.meta.dirname, '../..');

async function tempProject(files: readonly { path: string; content: string }[]): Promise<string> {
  await mkdir(join(forgeRoot, '.tmp/check'), { recursive: true });
  const dir = await mkdtemp(join(forgeRoot, '.tmp/check', 'project-'));
  for (const file of files) {
    await mkdir(join(dir, file.path, '..'), { recursive: true });
    await writeFile(join(dir, file.path), file.content, 'utf8');
  }
  return dir;
}

test.after(async () => {
  await rm(join(forgeRoot, '.tmp/check'), { recursive: true, force: true });
});

test('пустой модуль: proto-файлов нет — проверять нечего', async () => {
  const withBufYaml = await tempProject([{ path: 'buf.yaml', content: BUF_YAML }]);
  assert.deepEqual(await new BufDraftValidator(withBufYaml).check(), { kind: 'empty' });

  const bare = await tempProject([]);
  assert.deepEqual(await new BufDraftValidator(bare).check(), { kind: 'empty' });
});

test('модель без нарушений проходит Сверку 1', async () => {
  const project = await tempProject([
    { path: 'buf.yaml', content: BUF_YAML },
    { path: 'proto/shop/orders/model.proto', content: VALID_MODEL },
  ]);

  const result = await new BufDraftValidator(project).check();

  assert.equal(result.kind, 'valid');
  if (result.kind === 'valid') {
    assert.deepEqual(
      result.model.entities.map((entity) => entity.name),
      ['Customer'],
    );
    assert.deepEqual(
      result.source.files.map((file) => file.package),
      ['shop.orders'],
    );
  }
});

test('файл без пакета — нарушение lint с файлом и строкой', async () => {
  const project = await tempProject([
    { path: 'buf.yaml', content: BUF_YAML },
    { path: 'proto/shop/orders/model.proto', content: 'syntax = "proto3";\n\nmessage CustomerId {\n  string value = 1;\n}\n' },
  ]);

  const result = await new BufDraftValidator(project).check();

  assert.equal(result.kind, 'invalid');
  if (result.kind === 'invalid') {
    assert.ok(result.violations.length > 0);
    assert.equal(result.violations[0].file, 'proto/shop/orders/model.proto');
    assert.ok(result.violations[0].line > 0);
  }
});

test('ошибка компиляции — нарушение с файлом и строкой', async () => {
  // Сценарий «Ошибка компиляции»: поле объявлено дважды с одним именем.
  const project = await tempProject([
    { path: 'buf.yaml', content: BUF_YAML },
    {
      path: 'proto/shop/orders/model.proto',
      content: [
        'syntax = "proto3";',
        '',
        'package shop.orders;',
        '',
        'message CustomerId {',
        '  string value = 1;',
        '  string value = 2;',
        '}',
      ].join('\n'),
    },
  ]);

  const result = await new BufDraftValidator(project).check();

  assert.equal(result.kind, 'invalid');
  if (result.kind === 'invalid') {
    assert.equal(result.violations[0].file, 'proto/shop/orders/model.proto');
    assert.ok(result.violations[0].line > 0);
  }
});

test('Сущность без идентификатора — нарушение правил Домена', async () => {
  const project = await tempProject([
    { path: 'buf.yaml', content: BUF_YAML },
    {
      path: 'proto/shop/orders/model.proto',
      content: [
        'syntax = "proto3";',
        '',
        'package shop.orders;',
        '',
        'message Customer {',
        '  string name = 1;',
        '}',
      ].join('\n'),
    },
  ]);

  const result = await new BufDraftValidator(project).check();

  assert.equal(result.kind, 'invalid');
  if (result.kind === 'invalid') {
    assert.match(result.violations[0].message, /Сущность Customer без идентификатора/);
    assert.equal(result.violations[0].file, 'proto/shop/orders/model.proto');
    assert.equal(result.violations[0].line, 5);
  }
});

test('тип вне словаря — нарушение с файлом и строкой Атрибута', async () => {
  const project = await tempProject([
    { path: 'buf.yaml', content: BUF_YAML },
    {
      path: 'proto/shop/orders/model.proto',
      content: [
        'syntax = "proto3";',
        '',
        'package shop.orders;',
        '',
        'message CustomerId {',
        '  string value = 1;',
        '}',
        '',
        'message Customer {',
        '  CustomerId id = 1;',
        '  uint32 count = 2;',
        '}',
      ].join('\n'),
    },
  ]);

  const result = await new BufDraftValidator(project).check();

  assert.equal(result.kind, 'invalid');
  if (result.kind === 'invalid') {
    const violation = result.violations.find((v) => v.message.includes('count'));
    assert.ok(violation !== undefined);
    assert.equal(violation.file, 'proto/shop/orders/model.proto');
    assert.equal(violation.line, 11);
  }
});

test('ссылка на неизвестную Сущность — нарушение с файлом и строкой', async () => {
  const project = await tempProject([
    { path: 'buf.yaml', content: BUF_YAML },
    {
      path: 'proto/shop/orders/model.proto',
      content: [
        'syntax = "proto3";',
        '',
        'package shop.orders;',
        '',
        'message CustomerId {',
        '  string value = 1;',
        '}',
        '',
        'message OrderId {',
        '  string value = 1;',
        '}',
        '',
        'message Order {',
        '  OrderId id = 1;',
        '  CustomerId customer_id = 2;',
        '}',
      ].join('\n'),
    },
  ]);

  const result = await new BufDraftValidator(project).check();

  assert.equal(result.kind, 'invalid');
  if (result.kind === 'invalid') {
    const violation = result.violations.find((v) => v.message.includes('customer_id'));
    assert.ok(violation !== undefined);
    assert.equal(violation.file, 'proto/shop/orders/model.proto');
    assert.equal(violation.line, 15);
  }
});

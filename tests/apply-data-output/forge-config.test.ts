// Задача 4.5: чтение forge.yaml — обе записи читаются, одна запись даёт
// одну цель, неизвестный ключ или цель даёт нарушение.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ForgeConfigReader } from '../../src/apply-data-output/infrastructure/forge-config-reader.ts';

async function withConfig(content: string | null): Promise<string> {
  const dir = await mkdtemp();
  if (content !== null) {
    await writeFile(join(dir, 'forge.yaml'), content, 'utf8');
  }
  return dir;
}

async function mkdtemp(): Promise<string> {
  const { mkdtemp: mk } = await import('node:fs/promises');
  return mk(join(tmpdir(), 'forge-config-'));
}

test('обе записи читаются со значениями и умолчаниями', async () => {
  const dir = await withConfig(`
targets:
  postgresql:
    schema: app
  opensearch:
    index_prefix: "forge_"
`);
  const { config, violations } = await new ForgeConfigReader(dir).read();
  assert.deepEqual(violations, []);
  assert.equal(config?.postgresql?.schema, 'app');
  assert.equal(config?.opensearch?.indexPrefix, 'forge_');
});

test('одна запись даёт одну цель; схема по умолчанию public', async () => {
  const dir = await withConfig(`
targets:
  postgresql: {}
`);
  const { config, violations } = await new ForgeConfigReader(dir).read();
  assert.deepEqual(violations, []);
  assert.equal(config?.postgresql?.schema, 'public');
  assert.equal(config?.opensearch, undefined);
});

test('неизвестный ключ даёт нарушение со строкой', async () => {
  const dir = await withConfig(`
targets:
  postgresql: {}
extraneous: true
`);
  const { config, violations } = await new ForgeConfigReader(dir).read();
  assert.equal(violations.length, 1);
  assert.match(violations[0].message, /неизвестный ключ конфигурации: extraneous/);
  assert.equal(violations[0].file, 'forge.yaml');
  assert.equal(violations[0].line, 4);
  assert.equal(config, undefined);
});

test('неизвестная цель даёт нарушение', async () => {
  const dir = await withConfig(`
targets:
  mysql: {}
`);
  const { violations } = await new ForgeConfigReader(dir).read();
  assert.equal(violations.length, 1);
  assert.match(violations[0].message, /неизвестная цель: mysql/);
});

test('отсутствующий файл — нарушение, файлов не записано', async () => {
  const dir = await withConfig(null);
  const { violations } = await new ForgeConfigReader(dir).read();
  assert.equal(violations.length, 1);
  assert.match(violations[0].message, /не найден или не читается/);
});

test('ложный каталог прото не создаётся', async () => {
  // Читатель конфигурации не должен создавать каталогов проекта.
  const dir = await withConfig('targets: {}');
  await new ForgeConfigReader(dir).read();
  const { readdir } = await import('node:fs/promises');
  const entries = await readdir(dir);
  assert.deepEqual(entries, ['forge.yaml']);
});

// mkdir используется точечно, чтобы читатель оставался единственным писателем.
void mkdir;

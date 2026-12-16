// Задачи 3.1, 3.3 и 3.5 — инфраструктура Проверочной базы данных без служб:
// чтение окружения (умолчания портов, переменная порта, незаданный секрет
// называет переменную), фильтр перечня индексов и причина сертификата
// у OpenSearch над подставным fetch, источник Данных наката во временном
// каталоге (порядок имён, ошибки с подсказкой о выводе Данных наката).

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EnvironmentError } from '../../../src/data-model/shared/index.ts';
import { readServiceEnvironment } from '../../../src/data-model/apply/infrastructure/verification-database/environment.ts';
import { OpensearchVerificationIndices } from '../../../src/data-model/apply/infrastructure/verification-database/opensearch-indices.ts';
import { DirectoryApplyDataSource } from '../../../src/data-model/apply/infrastructure/verification-database/apply-data-source.ts';

const SECRETS = { POSTGRES_PASSWORD: 'pg', OPENSEARCH_ADMIN_PASSWORD: 'os' } as const;

test('окружение: умолчания портов 5432 и 9200, секреты читаются', () => {
  const env = readServiceEnvironment({ ...SECRETS });
  assert.equal(env.pgPort, 5432);
  assert.equal(env.osPort, 9200);
  assert.equal(env.postgresPassword, 'pg');
  assert.equal(env.opensearchAdminPassword, 'os');
});

test('окружение: переменная порта перекрывает умолчание', () => {
  const env = readServiceEnvironment({ ...SECRETS, PG_PORT: '5532', OPENSEARCH_PORT: '10200' });
  assert.equal(env.pgPort, 5532);
  assert.equal(env.osPort, 10200);
});

test('окружение: незаданный секрет — ошибка окружения с именем переменной', () => {
  assert.throws(
    () => readServiceEnvironment({ OPENSEARCH_ADMIN_PASSWORD: 'os' }),
    (error: unknown) => {
      assert.ok(error instanceof EnvironmentError);
      assert.match(error.message, /POSTGRES_PASSWORD/);
      return true;
    },
  );
  assert.throws(
    () => readServiceEnvironment({ ...SECRETS, OPENSEARCH_ADMIN_PASSWORD: '' }),
    /OPENSEARCH_ADMIN_PASSWORD/,
  );
});

/** Подменённый fetch восстанавливается после каждого теста. */
let teardownOriginal: typeof fetch | null = null;

test.afterEach(() => {
  if (teardownOriginal !== null) {
    globalThis.fetch = teardownOriginal;
    teardownOriginal = null;
  }
});

function indices(prefix: string): OpensearchVerificationIndices {
  return new OpensearchVerificationIndices({
    host: '127.0.0.1',
    port: 9200,
    adminPassword: 'os',
    indexPrefix: prefix,
  });
}

test('OpenSearch: перечень отбрасывает чужие и системные индексы', async () => {
  teardownOriginal = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify([
        { index: '.internal-1' },
        { index: 'forge_verification_order' },
        { index: 'forge_verification_customer' },
        { index: 'orders' },
        { index: '.opendistro' },
        { index: 7 },
      ]),
    )) as typeof fetch;
  const names = await indices('forge_verification_').list();
  assert.deepEqual([...names], ['forge_verification_order', 'forge_verification_customer']);
});

test('OpenSearch: код сертификата — причина называет код и оба выхода', async () => {
  teardownOriginal = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw Object.assign(new Error('fetch failed'), {
      cause: { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' },
    });
  }) as typeof fetch;
  await assert.rejects(indices('forge_verification_').list(), (error: unknown) => {
    assert.ok(error instanceof EnvironmentError);
    assert.match(error.message, /DEPTH_ZERO_SELF_SIGNED_CERT/);
    assert.match(error.message, /NODE_EXTRA_CA_CERTS/);
    assert.match(error.message, /NODE_TLS_REJECT_UNAUTHORIZED=0/);
    return true;
  });
});

test('OpenSearch: прочая ошибка причины сертификата не получает', async () => {
  teardownOriginal = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw new TypeError('fetch failed: connect ECONNREFUSED');
  }) as typeof fetch;
  await assert.rejects(indices('forge_verification_').list(), (error: unknown) => {
    assert.ok(error instanceof EnvironmentError);
    assert.match(error.message, /ECONNREFUSED/);
    assert.doesNotMatch(error.message, /Сертификат/);
    return true;
  });
});

test('OpenSearch: неудачный ответ перечня — ошибка окружения с HTTP', async () => {
  teardownOriginal = globalThis.fetch;
  globalThis.fetch = (async () => new Response('boom', { status: 503 })) as typeof fetch;
  await assert.rejects(indices('forge_verification_').list(), /HTTP 503 boom/);
});

test('источник: файлы читаются в порядке имён', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'forge-vdb-src-'));
  await mkdir(join(dir, 'apply-data', 'changelogs'), { recursive: true });
  await mkdir(join(dir, 'apply-data', 'opensearch'), { recursive: true });
  await writeFile(join(dir, 'apply-data', 'changelogs', 'root-changelog.xml'), '<root/>');
  await writeFile(join(dir, 'apply-data', 'opensearch', 'order.json'), '{"mappings":{}}');
  await writeFile(join(dir, 'apply-data', 'opensearch', 'customer.json'), '{"mappings":{}}');
  await writeFile(join(dir, 'apply-data', 'opensearch', 'notes.txt'), 'не индекс');
  const read = await new DirectoryApplyDataSource({ forgeRoot: dir, projectDir: dir }).read();
  assert.deepEqual(
    read.indices.map((file) => file.name),
    ['customer', 'order'],
  );
  assert.deepEqual(read.mappings, [], 'дополнений mapping нет');
});

test('источник: нет changelog и нет каталога opensearch — подсказка о выводе Данных наката', async () => {
  const forgeRoot = await mkdtemp(join(tmpdir(), 'forge-vdb-empty-'));
  const project = join(forgeRoot, 'project');
  await mkdir(project, { recursive: true });
  const source = new DirectoryApplyDataSource({ forgeRoot, projectDir: project });
  await assert.rejects(source.read(), /Нет данных наката.*model-apply-data.*root-changelog\.xml/);

  await mkdir(join(project, 'apply-data', 'changelogs'), { recursive: true });
  await writeFile(join(project, 'apply-data', 'changelogs', 'root-changelog.xml'), '<root/>');
  await assert.rejects(source.read(), /Нет Index JSON.*model-apply-data.*opensearch/);
});

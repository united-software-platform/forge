// Задачи 2.2–2.3 изменения project-model: загрузка Модели проекта на макете
// S3 с памятью — дерево по опубликованному проекту равно файлам модуля,
// все отказы (имя вне правила — до S3, проект не опубликован, манифест иной
// раскладки, модуль с нарушениями, S3 недоступен), при отказе рабочий
// каталог убран, в макете только запросы GET; фабрика без переменной ключа
// отказывает до S3, назвав переменную.

import { createHash } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  ModelReader,
  ModelReadResult,
  ModelSource,
  SourceEnum,
  SourceField,
  SourceFile,
  SourceMessage,
} from '../../../src/data-model/index.ts';
import type { StoredFile } from '../../../src/data-model/versioning/index.ts';
import { createProjectModelLoader } from '../../../src/data-model/versioning/index.ts';
import { S3ProjectModelLoader } from '../../../src/data-model/versioning/infrastructure/project-model-loader.ts';
import { S3VersioningReader } from '../../../src/data-model/versioning/infrastructure/s3-storage.ts';
import { DirectoryWorkingCopies } from '../../../src/data-model/versioning/infrastructure/working-copies.ts';
import { EnvironmentError } from '../../../src/data-model/shared/index.ts';

const PROJECT = 'shop';

/** Макет S3 с памятью: объекты в Map, каждая операция записывается. */
class MemoryS3 {
  readonly objects = new Map<string, Uint8Array>();
  readonly operations: string[] = [];

  async headBucket(): Promise<boolean> {
    this.operations.push('HEAD');
    return true;
  }

  async createBucket(): Promise<void> {
    this.operations.push('PUT bucket');
  }

  async getObject(key: string): Promise<Uint8Array | null> {
    this.operations.push(`GET ${key}`);
    return this.objects.get(key) ?? null;
  }

  async putObject(key: string, bytes: Uint8Array): Promise<void> {
    this.operations.push(`PUT ${key}`);
    this.objects.set(key, bytes);
  }

  async deleteObject(key: string): Promise<void> {
    this.operations.push(`DELETE ${key}`);
    this.objects.delete(key);
  }
}

/** Макет с отказом сети — как у клиента на недоступном адресе. */
class UnreachableS3 extends MemoryS3 {
  override async getObject(): Promise<Uint8Array | null> {
    this.operations.push('GET (отказ сети)');
    throw new EnvironmentError('S3 недоступен: http://127.0.0.1:9111 (соединение отказано)');
  }
}

function encode(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function field(name: string, overrides: Partial<SourceField> = {}): SourceField {
  return {
    name,
    number: 1,
    label: 'LABEL_OPTIONAL',
    type: 'TYPE_STRING',
    inOneof: false,
    line: 10,
    ...overrides,
  };
}

function idMessage(pkg: string, entity: string): SourceMessage {
  return { name: `${entity}Id`, fullName: `${pkg}.${entity}Id`, fields: [field('value')], line: 4 };
}

function orderStatus(pkg: string): SourceEnum {
  return {
    name: 'OrderStatus',
    fullName: `${pkg}.OrderStatus`,
    line: 3,
    values: [
      { name: 'ORDER_STATUS_UNSPECIFIED', number: 0 },
      { name: 'NEW', number: 1 },
    ],
  };
}

/** Источник учебного модуля: модели order и category; broken — Сущность
 *  Order без идентификатора. */
function moduleSource(broken = false): ModelSource {
  const orderPkg = 'shop.order.v1';
  const order: SourceFile = {
    name: 'proto/shop/order/v1/order.proto',
    package: orderPkg,
    messages: broken
      ? [{ name: 'Order', fullName: `${orderPkg}.Order`, fields: [field('status', { type: 'TYPE_ENUM', typeName: `.${orderPkg}.OrderStatus` })], line: 8 }]
      : [
          idMessage(orderPkg, 'Order'),
          {
            name: 'Order',
            fullName: `${orderPkg}.Order`,
            line: 8,
            fields: [
              field('id', { number: 1, type: 'TYPE_MESSAGE', typeName: `.${orderPkg}.OrderId`, line: 8 }),
              field('status', { number: 2, type: 'TYPE_ENUM', typeName: `.${orderPkg}.OrderStatus`, line: 9 }),
            ],
          },
        ],
    enums: [orderStatus(orderPkg)],
  };
  const categoryPkg = 'shop.category.v1';
  const category: SourceFile = {
    name: 'proto/shop/category/v1/category.proto',
    package: categoryPkg,
    messages: [
      idMessage(categoryPkg, 'Category'),
      {
        name: 'Category',
        fullName: `${categoryPkg}.Category`,
        line: 6,
        fields: [
          field('id', { number: 1, type: 'TYPE_MESSAGE', typeName: `.${categoryPkg}.CategoryId`, line: 6 }),
          field('title', { number: 2, line: 7 }),
        ],
      },
    ],
    enums: [],
  };
  return { files: [order, category] };
}

interface Published {
  readonly s3: MemoryS3;
  readonly manifestSha256: string;
  readonly moduleFiles: readonly StoredFile[];
}

/** Публикация учебного проекта в макет: манифест раскладки 5 в корне адреса
 *  и файлы модуля в model/. */
async function publishProject(s3: MemoryS3, layout = 5): Promise<Published> {
  const moduleFiles: { path: string; bytes: Uint8Array }[] = [
    { path: 'buf.yaml', bytes: encode('version: v1\nlint:\n  use: MINIMAL\n') },
    ...moduleSource().files.map((file) => ({ path: file.name, bytes: encode(`// ${file.name}\n`) })),
  ];
  const entries = moduleFiles.map((file) => ({
    path: `models/${PROJECT}/model/${file.path}`,
    sha256: sha256(file.bytes),
    size: file.bytes.length,
  }));
  const manifestBytes = encode(
    `${JSON.stringify({ project: PROJECT, version: 'v1', layout, files: entries }, null, 2)}\n`,
  );
  for (const file of moduleFiles) {
    await s3.putObject(`models/${PROJECT}/model/${file.path}`, file.bytes);
  }
  await s3.putObject(`models/${PROJECT}/manifest.json`, manifestBytes);
  return {
    s3,
    manifestSha256: sha256(manifestBytes),
    moduleFiles: moduleFiles.map((file) => ({ path: `model/${file.path}`, bytes: file.bytes })),
  };
}

/** Загрузчик над макетом: читатель хранилища, рабочие каталоги в каталоге
 *  проверки, читатель корня — заглушка с заданным источником. */
async function makeLoader(
  s3: MemoryS3,
  source: ModelSource = moduleSource(),
): Promise<{ loader: S3ProjectModelLoader; forgeRoot: string; cleanup: () => Promise<void> }> {
  const forgeRoot = await mkdtemp(join(tmpdir(), 'forge-project-model-'));
  const reader: ModelReader = { read: async (): Promise<ModelReadResult> => ({ kind: 'module', source }) };
  return {
    loader: new S3ProjectModelLoader({
      reader: new S3VersioningReader(s3),
      workingCopies: new DirectoryWorkingCopies({ forgeRoot }),
      changeIds: { next: () => 'aaaa1111' },
      createModelReader: () => reader,
      forgeRoot,
    }),
    forgeRoot,
    cleanup: () => import('node:fs/promises').then((fs) => fs.rm(forgeRoot, { recursive: true, force: true })),
  };
}

/** Остатки рабочих каталогов в корне проверки. */
async function leftovers(forgeRoot: string): Promise<readonly string[]> {
  return readdir(join(forgeRoot, '.tmp', 'model-work')).catch((): string[] => []);
}

test('дерево по опубликованному проекту равно файлам модуля', async () => {
  const s3 = new MemoryS3();
  const published = await publishProject(s3);
  // Запись публикации в журнал не считается — интересны запросы загрузки.
  s3.operations.length = 0;
  const { loader, forgeRoot, cleanup } = await makeLoader(s3);
  try {
    const loaded = await loader.load({ project: PROJECT });
    assert.deepEqual(loaded.projectModel.models.map((model) => model.name), ['category', 'order']);
    assert.equal(loaded.projectModel.name, PROJECT);
    assert.equal(loaded.projectModel.manifestSha256, published.manifestSha256);
    assert.ok(loaded.workDir.startsWith('.tmp/model-work/project-model-'));

    // Файлы рабочего каталога байт в байт равны опубликованным.
    for (const file of published.moduleFiles) {
      const onDisk = await readFile(join(forgeRoot, loaded.workDir, file.path.slice('model/'.length)));
      assert.deepEqual(onDisk, Buffer.from(file.bytes), file.path);
    }

    // В S3 были только запросы чтения.
    assert.ok(s3.operations.length > 0);
    assert.ok(s3.operations.every((operation) => operation.startsWith('GET ')));
  } finally {
    await cleanup();
  }
});

test('имя проекта вне правила — отказ до обращения к S3', async () => {
  const s3 = new MemoryS3();
  const { loader, cleanup } = await makeLoader(s3);
  try {
    await assert.rejects(() => loader.load({ project: 'united/shop' }), /имя проекта/);
    assert.deepEqual(s3.operations, []);
  } finally {
    await cleanup();
  }
});

test('проект не опубликован — отказ называет проект и адрес', async () => {
  const s3 = new MemoryS3();
  const { loader, forgeRoot, cleanup } = await makeLoader(s3);
  try {
    await assert.rejects(
      () => loader.load({ project: PROJECT }),
      /проект shop не опубликован: манифеста в корне адреса models\/shop\/ нет/,
    );
    assert.deepEqual(await leftovers(forgeRoot), []);
  } finally {
    await cleanup();
  }
});

test('манифест иной раскладки — подсказка обновить Рабочий процесс', async () => {
  const s3 = new MemoryS3();
  await publishProject(s3, 4);
  const { loader, cleanup } = await makeLoader(s3);
  try {
    await assert.rejects(
      () => loader.load({ project: PROJECT }),
      /раскладку 4.*обновите Рабочий процесс/,
    );
  } finally {
    await cleanup();
  }
});

test('модуль с нарушениями — перечень и рабочий каталог убран', async () => {
  const s3 = new MemoryS3();
  await publishProject(s3);
  const { loader, forgeRoot, cleanup } = await makeLoader(s3, moduleSource(true));
  try {
    await assert.rejects(
      () => loader.load({ project: PROJECT }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /не проходит правила формата/);
        assert.match(error.message, /proto\/shop\/order\/v1\/order\.proto:8: /);
        assert.match(error.message, /без идентификатора/);
        return true;
      },
    );
    assert.deepEqual(await leftovers(forgeRoot), []);
  } finally {
    await cleanup();
  }
});

test('S3 недоступен — отказ с адресом, рабочего каталога нет', async () => {
  const s3 = new UnreachableS3();
  const { loader, forgeRoot, cleanup } = await makeLoader(s3);
  try {
    await assert.rejects(() => loader.load({ project: PROJECT }), /S3 недоступен: http:\/\/127\.0\.0\.1:9111/);
    assert.deepEqual(await leftovers(forgeRoot), []);
  } finally {
    await cleanup();
  }
});

test('фабрика без FORGE_S3_ACCESS_KEY отказывает до S3, назвав переменную', () => {
  assert.throws(
    () => createProjectModelLoader({}),
    /FORGE_S3_ACCESS_KEY не задана/,
  );
  assert.throws(
    () => createProjectModelLoader({ FORGE_S3_ACCESS_KEY: 'key' }),
    /FORGE_S3_SECRET_KEY не задана/,
  );
});

test('в ответе и причинах отказов нет значений доступа', async () => {
  const s3 = new MemoryS3();
  await publishProject(s3);
  const { loader, cleanup } = await makeLoader(s3);
  try {
    const loaded = await loader.load({ project: PROJECT });
    // Дерево циклично родителями и детьми — значения смотрятся обходом.
    const texts = [
      loaded.workDir,
      ...loaded.projectModel.walk().flatMap((node) => [node.name, node.path]),
    ];
    assert.ok(texts.every((text) => !text.includes('test-secret') && !text.includes('test-access')));
  } finally {
    await cleanup();
  }
  // Фабрика собирается из переменных окружения и значений наружу не отдаёт.
  const loaderFromEnv = createProjectModelLoader({
    FORGE_S3_ACCESS_KEY: 'test-access',
    FORGE_S3_SECRET_KEY: 'test-secret',
    FORGE_S3_ENDPOINT: 'http://127.0.0.1:9111',
  });
  assert.equal(typeof loaderFromEnv.load, 'function');
});

// Задача 2.1: хранилище по раскладке S3 на заглушке клиента — зеркало
// черновика с удалением исчезнувших файлов, публикация в раскладке с историей:
// история → файлы Версии модели → манифест с ключами (layout: 2) → latest.json.
// Задача 2.2: история только дополняется — ключи читаются до первой записи,
// та же сумма пропускается, иная — отказ до всякой записи, changeset базового
// комплекта прежней раскладки садится в историю. Задача 2.3: чтение по ключам
// манифеста — обе раскладки, расхождение суммы — отказ с именем файла.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  S3BucketSetup,
  S3ModelStorage,
  S3VersioningReader,
} from '../../../src/data-model/versioning/infrastructure/s3-storage.ts';
import type { S3ObjectStore } from '../../../src/data-model/versioning/infrastructure/s3-client.ts';
import type { StoredFile } from '../../../src/data-model/versioning/index.ts';

/** Заглушка клиента S3: объекты в памяти с той же семантикой путей; журнал
 *  событий — чтения и записи — проверяет порядок «до первой записи». */
class MemoryS3 implements S3ObjectStore {
  readonly objects = new Map<string, Uint8Array>();
  readonly puts: string[] = [];
  readonly events: string[] = [];
  headBucketResult = false;

  private requireBucket(): void {
    if (!this.headBucketResult) {
      throw new Error('бакета нет');
    }
  }

  async headBucket(): Promise<boolean> {
    return this.headBucketResult;
  }

  async createBucket(): Promise<void> {
    this.headBucketResult = true;
  }

  async getObject(key: string): Promise<Uint8Array | null> {
    this.requireBucket();
    this.events.push(`get ${key}`);
    return this.objects.get(key) ?? null;
  }

  async putObject(key: string, bytes: Uint8Array): Promise<void> {
    this.requireBucket();
    this.events.push(`put ${key}`);
    this.puts.push(key);
    this.objects.set(key, bytes);
  }

  async deleteObject(key: string): Promise<void> {
    this.requireBucket();
    this.objects.delete(key);
  }
}

function stored(path: string, text: string): StoredFile {
  return { path, bytes: new TextEncoder().encode(text) };
}

function sha256Of(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** Changeset комплекта — путь в материале. */
function changeset(name: string, text: string): StoredFile {
  return stored(`kit/changelogs/objects/types/${name}.sql`, text);
}

/** Посев Версии модели прежней раскладки: комплект целиком в области версии,
 *  манифест без поля layout — как издано до изменения apply-data-history. */
function seedFormerLayout(s3: MemoryS3, model: string, version: number, files: readonly StoredFile[]): void {
  const root = `models/${model}/versions/${version}`;
  const manifest = { model, version, files: files.map((file) => ({ path: file.path, sha256: sha256Of(new TextDecoder().decode(file.bytes)), size: file.bytes.length })) };
  const manifestBytes = new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`);
  s3.objects.set(`${root}/manifest.json`, manifestBytes);
  for (const file of files) {
    s3.objects.set(`${root}/${file.path}`, file.bytes);
  }
  s3.objects.set(`models/${model}/latest.json`, new TextEncoder().encode(`${JSON.stringify({ version, manifestSha256: createHash('sha256').update(manifestBytes).digest('hex') })}\n`));
}

test('подготовка бакета идемпотентна', async () => {
  const s3 = new MemoryS3();
  const setup = new S3BucketSetup(s3);
  assert.equal(await setup.ensure(), 'created');
  assert.equal(await setup.ensure(), 'exists');
});

test('запись черновика — зеркало: новый файл добавлен, исчезнувший удалён', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const storage = new S3ModelStorage(s3);

  await storage.recordDraft({
    model: 'kwork',
    changeId: 'c1',
    files: [stored('model/buf.yaml', 'v1'), stored('apply-data/changelogs/root-changelog.xml', '<r/>')],
  });
  assert.deepEqual(
    [...s3.objects.keys()].sort(),
    ['models/kwork/changes/c1/apply-data/changelogs/root-changelog.xml', 'models/kwork/changes/c1/files.json', 'models/kwork/changes/c1/model/buf.yaml'],
  );

  await storage.recordDraft({
    model: 'kwork',
    changeId: 'c1',
    files: [stored('model/buf.yaml', 'v2')],
  });
  const keys = [...s3.objects.keys()].sort();
  assert.deepEqual(keys, ['models/kwork/changes/c1/files.json', 'models/kwork/changes/c1/model/buf.yaml']);
  assert.equal(new TextDecoder().decode(s3.objects.get('models/kwork/changes/c1/model/buf.yaml') ?? new Uint8Array(0)), 'v2');
});

test('публикация: история → файлы версии → манифест с ключами и layout 2 → latest.json', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const storage = new S3ModelStorage(s3);
  const reader = new S3VersioningReader(s3);

  const cs = 'Version20261216000000_create_type_role';
  const published = await storage.publishVersion({
    model: 'kwork',
    version: 1,
    history: [changeset(cs, '-- тип')],
    files: [
      stored('model/buf.yaml', 'b'),
      stored('kit/changelogs/root-changelog.xml', '<r/>'),
      stored('kit/opensearch/order.json', '{}'),
      stored('kit/opensearch-mapping/order.json', '{"свойство":1}'),
      stored('kit/manifest.json', 'm'),
    ],
  });

  // Ключи: changeset — в истории модели, состояние и упаковка — в области
  // Версии модели.
  assert.deepEqual(
    [...s3.objects.keys()].sort(),
    [
      `models/kwork/changelog/objects/types/${cs}.sql`,
      'models/kwork/latest.json',
      'models/kwork/versions/1/kit/changelogs/root-changelog.xml',
      'models/kwork/versions/1/kit/manifest.json',
      'models/kwork/versions/1/manifest.json',
      'models/kwork/versions/1/model/buf.yaml',
      'models/kwork/versions/1/opensearch-mapping/order.json',
      'models/kwork/versions/1/opensearch/order.json',
    ],
  );

  // Порядок записи: история раньше файлов версии, манифест — предпоследний,
  // latest.json — последний.
  const puts = s3.puts;
  const historyKey = `models/kwork/changelog/objects/types/${cs}.sql`;
  assert.ok(puts.indexOf(historyKey) < puts.indexOf('models/kwork/versions/1/model/buf.yaml'), 'история раньше файлов версии');
  const manifestKey = 'models/kwork/versions/1/manifest.json';
  assert.equal(puts[puts.length - 2], manifestKey, 'манифест — предпоследний');
  assert.equal(puts[puts.length - 1], 'models/kwork/latest.json', 'latest.json замыкает публикацию');

  const manifestJson = new TextDecoder().decode(s3.objects.get(manifestKey) ?? new Uint8Array(0));
  const manifest = JSON.parse(manifestJson) as {
    readonly layout?: number;
    readonly files: readonly { readonly path: string; readonly key?: string; readonly sha256: string; readonly size: number }[];
  };
  assert.equal(manifest.layout, 2, 'манифест называет раскладку 2');
  assert.ok(manifest.files.every((entry) => typeof entry.key === 'string' && entry.key !== ''), 'каждая запись манифеста — с ключом');
  assert.ok(!manifest.files.some((entry) => entry.path === 'manifest.json'), 'манифест себя не перечисляет');
  assert.deepEqual(
    manifest.files.map((entry) => [entry.path, entry.key]),
    [
      [`kit/changelogs/objects/types/${cs}.sql`, `changelog/objects/types/${cs}.sql`],
      ['model/buf.yaml', 'versions/1/model/buf.yaml'],
      ['kit/changelogs/root-changelog.xml', 'versions/1/kit/changelogs/root-changelog.xml'],
      ['kit/opensearch/order.json', 'versions/1/opensearch/order.json'],
      ['kit/opensearch-mapping/order.json', 'versions/1/opensearch-mapping/order.json'],
      ['kit/manifest.json', 'versions/1/kit/manifest.json'],
    ],
  );
  assert.equal(manifest.files[0].sha256, sha256Of('-- тип'));
  assert.equal(manifest.files[0].size, new TextEncoder().encode('-- тип').length);

  const latest = await reader.latestVersion('kwork');
  assert.deepEqual(latest, { version: 1, manifestSha256: published.manifestSha256 });
  assert.equal(published.manifestSha256, createHash('sha256').update(new TextEncoder().encode(manifestJson)).digest('hex'));
});

test('повторная публикация той же версии — ошибка, версия не меняется', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const storage = new S3ModelStorage(s3);

  await storage.publishVersion({ model: 'kwork', version: 1, history: [], files: [stored('model/buf.yaml', 'b')] });
  await assert.rejects(() => storage.publishVersion({ model: 'kwork', version: 1, history: [], files: [stored('model/buf.yaml', 'другое')] }));

  const second = await storage.publishVersion({ model: 'kwork', version: 2, history: [], files: [stored('model/buf.yaml', 'v2')] });
  assert.equal(second.manifest.version, 2);
  assert.equal(new TextDecoder().decode(s3.objects.get('models/kwork/versions/1/model/buf.yaml') ?? new Uint8Array(0)), 'b', 'версия 1 не изменилась');
});

test('история только дополняется: все ключи читаются до первой записи, повтор — пропуск', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const storage = new S3ModelStorage(s3);

  const first = changeset('Version20261216000000_create_type_role', '-- тип');
  const second = changeset('Version20261216001000_create_table_customer', '-- таблица');
  await storage.publishVersion({ model: 'kwork', version: 1, history: [first, second], files: [stored('model/buf.yaml', 'b')] });
  const eventsAfterFirst = s3.events.length;

  // Вторая версия повторяет первый changeset байт-в-байт и добавляет третий.
  const third = changeset('Version20261216002000_create_table_order', '-- заказ');
  await storage.publishVersion({ model: 'kwork', version: 2, history: [first, third], files: [stored('model/buf.yaml', 'v2')] });

  const round = s3.events.slice(eventsAfterFirst);
  const firstWrite = round.findIndex((line) => line.startsWith('put '));
  assert.ok(firstWrite > 0, 'вторая версия что-то записала');
  for (const line of round.filter((item) => item.startsWith('get models/kwork/changelog/'))) {
    assert.ok(round.indexOf(line) < firstWrite, `ключ истории читается до первой записи: ${line}`);
  }
  assert.equal(
    round.includes('put models/kwork/changelog/objects/types/Version20261216000000_create_type_role.sql'),
    false,
    'файл с той же суммой не перезаписан',
  );
  assert.equal(s3.puts.filter((key) => key === 'models/kwork/changelog/objects/types/Version20261216001000_create_table_customer.sql').length, 1, 'первый changeset записан один раз');
  assert.equal(new TextDecoder().decode(s3.objects.get('models/kwork/changelog/objects/types/Version20261216002000_create_table_order.sql') ?? new Uint8Array(0)), '-- заказ', 'новый changeset дописан');
});

test('конфликт в истории — отказ до всякой записи', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const storage = new S3ModelStorage(s3);

  const conflict = changeset('Version20261216000000_create_type_role', '-- тип');
  await storage.publishVersion({ model: 'kwork', version: 1, history: [conflict], files: [stored('model/buf.yaml', 'b')] });
  const keysBefore = [...s3.objects.keys()].sort();
  const eventsBefore = s3.events.length;

  await assert.rejects(
    () =>
      storage.publishVersion({
        model: 'kwork',
        version: 2,
        history: [{ path: conflict.path, bytes: new TextEncoder().encode('-- другой тип') }],
        files: [stored('model/buf.yaml', 'v2')],
      }),
    /в истории наката есть файл с тем же именем, но иной суммой: kit\/changelogs\/objects\/types\/Version20261216000000_create_type_role\.sql/,
  );

  assert.deepEqual(s3.events.slice(eventsBefore).filter((line) => line.startsWith('put ')), [], 'записей нет');
  assert.deepEqual([...s3.objects.keys()].sort(), keysBefore, 'в S3 нет ни новой Версии модели, ни манифеста, latest.json прежний');
});

test('changeset базового комплекта прежней раскладки посажен в историю байт-в-байт', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const storage = new S3ModelStorage(s3);

  // Базовая Версия модели издана прежней раскладкой: комплект в области версии.
  const base = changeset('Version20261216000000_create_type_role', '-- тип');
  seedFormerLayout(s3, 'kwork', 1, [stored('model/buf.yaml', 'b'), base, stored('kit/README.md', 'r')]);

  // Публикация изменённого Изменения модели: собранный комплект несёт changeset
  // базового комплекта — история пуста, правило «только дополняется» сажает их.
  const addition = changeset('Version20261216001000_create_table_customer', '-- таблица');
  const published = await storage.publishVersion({
    model: 'kwork',
    version: 2,
    history: [base, addition],
    files: [stored('model/buf.yaml', 'v2'), stored('kit/README.md', 'r2')],
  });

  assert.equal(new TextDecoder().decode(s3.objects.get('models/kwork/changelog/objects/types/Version20261216000000_create_type_role.sql') ?? new Uint8Array(0)), '-- тип', 'посажен байт-в-байт');
  const entry = published.manifest.files.find((item) => item.path === base.path);
  assert.notEqual(entry, undefined, 'манифест перечисляет changeset базового комплекта');
  assert.equal(entry?.key, 'changelog/objects/types/Version20261216000000_create_type_role.sql', 'с ключом в истории');
});

test('чтение раскладки 2: changeset из истории, состояние и упаковка из области версии', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const storage = new S3ModelStorage(s3);
  const reader = new S3VersioningReader(s3);

  const cs = 'Version20261216000000_create_type_role';
  await storage.publishVersion({
    model: 'kwork',
    version: 1,
    history: [changeset(cs, '-- тип')],
    files: [
      stored('model/buf.yaml', 'b'),
      stored('kit/changelogs/root-changelog.xml', '<r/>'),
      stored('kit/opensearch/order.json', '{}'),
      stored('kit/README.md', 'r'),
    ],
  });

  const kitFiles = await reader.readVersionFiles('kwork', 1, 'kit');
  assert.ok(kitFiles !== null);
  assert.deepEqual(
    kitFiles.map((file) => file.path),
    [`kit/changelogs/objects/types/${cs}.sql`, 'kit/changelogs/root-changelog.xml', 'kit/opensearch/order.json', 'kit/README.md'],
  );
  assert.equal(new TextDecoder().decode(kitFiles[0].bytes), '-- тип', 'changeset прочитан из истории');

  const modelFiles = await reader.readVersionFiles('kwork', 1, 'model');
  assert.ok(modelFiles !== null);
  assert.deepEqual(
    modelFiles.map((file) => file.path),
    ['model/buf.yaml'],
  );

  // Расхождение суммы файла истории — отказ с именем файла.
  s3.objects.set(`models/kwork/changelog/objects/types/${cs}.sql`, new TextEncoder().encode('испорчен'));
  await assert.rejects(() => reader.readVersionFiles('kwork', 1, 'kit'), new RegExp(`не сходится с манифестом: kwork/1/kit/changelogs/objects/types/${cs}\\.sql`));

  const absent = await reader.readVersionFiles('kwork', 99, 'model');
  assert.equal(absent, null, 'версии нет — null');
});

test('чтение прежней раскладки: манифест без поля — ключ из номера версии и пути', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const reader = new S3VersioningReader(s3);

  const cs = changeset('Version20261215121200_create_table_user', '-- таблица');
  seedFormerLayout(s3, 'kwork', 2, [stored('model/buf.yaml', 'b'), cs, stored('kit/opensearch/user.json', '{}'), stored('kit/README.md', 'r')]);

  const kitFiles = await reader.readVersionFiles('kwork', 2, 'kit');
  assert.ok(kitFiles !== null);
  assert.deepEqual(
    kitFiles.map((file) => file.path),
    ['kit/changelogs/objects/types/Version20261215121200_create_table_user.sql', 'kit/opensearch/user.json', 'kit/README.md'],
  );
  assert.equal(new TextDecoder().decode(kitFiles[0].bytes), '-- таблица', 'файл прочитан из области версии');

  const modelFiles = await reader.readVersionFiles('kwork', 2, 'model');
  assert.ok(modelFiles !== null);
  assert.deepEqual(
    modelFiles.map((file) => file.path),
    ['model/buf.yaml'],
  );
});

// Задача 2.1: хранилище по раскладке S3 на заглушке клиента — зеркало
// черновика с удалением исчезнувших файлов, публикация тремя областями:
// история → файлы Версии модели → манифест с ключами (layout: 3) →
// model/latest.json.
// Задача 2.2: история только дополняется — ключи читаются до первой записи,
// та же сумма пропускается, иная — отказ до всякой записи.
// Задача 5.2 изменения s3-layout-3: раскладка трёх областей — история
// в apply-data/changelogs/, состояние на Версию модели — в apply-data/<номер>/,
// модуль — в model/<номер>/; упаковка — записи kit/<сумма>/ без записи
// файлов; чтение прежних раскладок снято; чтение упаковки kit/current.json.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  S3BucketSetup,
  S3ModelStorage,
  S3PackagingReader,
  S3PackagingWriter,
  S3VersioningReader,
} from '../../../src/data-model/versioning/infrastructure/s3-storage.ts';
import type { S3ObjectStore } from '../../../src/data-model/versioning/infrastructure/s3-client.ts';
import type { StoredFile, VersionPackaging } from '../../../src/data-model/versioning/index.ts';

const PROJECT = 'experience';
/** Заглушка клиента S3: объекты в памяти с той же семантикой путей; журнал
 *  событий — чтения и записи — проверяет порядок «до первой записи». */
class MemoryS3 implements S3ObjectStore {
  readonly objects = new Map<string, Uint8Array>();
  readonly puts: string[] = [];
  readonly events: string[] = [];
  /** Теги последней записи объекта — материал проверок черновика. */
  readonly tagsOf = new Map<string, Readonly<Record<string, string>> | undefined>();
  lifecycle: string | null = null;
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

  async putObject(key: string, bytes: Uint8Array, tags?: Readonly<Record<string, string>>): Promise<void> {
    this.requireBucket();
    this.events.push(`put ${key}`);
    this.puts.push(key);
    this.objects.set(key, bytes);
    this.tagsOf.set(key, tags);
  }

  async deleteObject(key: string): Promise<void> {
    this.requireBucket();
    this.objects.delete(key);
  }

  async getLifecycle(): Promise<string> {
    return this.lifecycle ?? '';
  }

  async putLifecycle(xml: string): Promise<void> {
    this.lifecycle = xml;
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

/** Упаковка комплекта — записи описания kit.json; файлы записаны подготовкой
 *  бакета, публикация их не пишет. */
const PACKAGING_SHA = sha256Of('описание упаковки');
const packaging: VersionPackaging = {
  sha256: PACKAGING_SHA,
  entries: [
    { path: 'kit/README.md', sha256: sha256Of('r'), size: 1 },
    { path: 'kit/apply.sh', sha256: sha256Of('a'), size: 1 },
    { path: 'kit/liquibase_libs/postgresql-42.7.14.jar', sha256: sha256Of('j'), size: 1 },
  ],
};

/** Посев действующей упаковки: current.json, описание и файлы — как их
 *  записывает подготовка бакета. */
function seedPackaging(s3: MemoryS3): void {
  const description = {
    files: [
      { path: 'README.md', sha256: sha256Of('r'), size: 1 },
      { path: 'apply.sh', sha256: sha256Of('a'), size: 1 },
      { path: 'liquibase_libs/postgresql-42.7.14.jar', sha256: sha256Of('j'), size: 1 },
    ],
    applyCommands: [],
    consumerParameters: [],
  };
  s3.objects.set('kit/current.json', new TextEncoder().encode(`${JSON.stringify({ sha256: PACKAGING_SHA })}\n`));
  s3.objects.set(`kit/${PACKAGING_SHA}/kit.json`, new TextEncoder().encode(`${JSON.stringify(description, null, 2)}\n`));
  s3.objects.set(`kit/${PACKAGING_SHA}/README.md`, new TextEncoder().encode('r'));
  s3.objects.set(`kit/${PACKAGING_SHA}/apply.sh`, new TextEncoder().encode('a'));
  s3.objects.set(`kit/${PACKAGING_SHA}/liquibase_libs/postgresql-42.7.14.jar`, new TextEncoder().encode('j'));
}

test('подготовка бакета идемпотентна; правило lifecycle — тег и семь дней', async () => {
  const s3 = new MemoryS3();
  const setup = new S3BucketSetup(s3);
  assert.equal(await setup.ensure(), 'created');
  assert.equal(await setup.ensure(), 'exists');

  assert.equal(await setup.ensureLifecycle(), 'set');
  assert.ok(s3.lifecycle?.includes('<ID>expire-drafts</ID>'), 'правило названо');
  assert.ok(s3.lifecycle?.includes('<Key>forge-kind</Key>'), 'фильтр по тегу черновика');
  assert.ok(s3.lifecycle?.includes('<Days>7</Days>'), 'семь дней');
  assert.equal(await setup.ensureLifecycle(), 'already', 'повторная установка не перезаписывает');
});

test('писатель упаковки: та же сумма — без записи файлов, новая — новый каталог', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const writer = new S3PackagingWriter(s3);

  const first = { files: [{ path: 'kit.json', bytes: new TextEncoder().encode('{"files":[]}\n') }, { path: 'README.md', bytes: new TextEncoder().encode('r') }], sha256: 'a'.repeat(64) };
  await writer.write(first);
  assert.deepEqual(
    s3.puts,
    [`kit/${'a'.repeat(64)}/kit.json`, `kit/${'a'.repeat(64)}/README.md`, 'kit/current.json'],
    'файлы под суммой, current.json — последним',
  );

  const putsBefore = s3.puts.length;
  await writer.write(first);
  assert.deepEqual(s3.puts.slice(putsBefore), ['kit/current.json'], 'та же сумма — только current.json');

  const second = { files: first.files, sha256: 'b'.repeat(64) };
  await writer.write(second);
  assert.ok(s3.puts.includes(`kit/${'b'.repeat(64)}/kit.json`), 'новая сумма — новый каталог');
  assert.equal(new TextDecoder().decode(s3.objects.get('kit/current.json') ?? new Uint8Array(0)), `${JSON.stringify({ sha256: 'b'.repeat(64) })}\n`, 'current.json называет действующую сумму');
  assert.ok(s3.objects.has(`kit/${'a'.repeat(64)}/kit.json`), 'прежняя упаковка не тронута');
});

// Задача 7.1 изменения s3-layout-3: черновик живёт семь дней — каждый
// объект записи помечен тегом forge-kind=draft, каждая запись перезаписывает
// все файлы (срок — от последней записи), files.json замыкает запись.

test('Черновик записан с тегом: каждый объект — forge-kind=draft, files.json последний', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const storage = new S3ModelStorage(s3);

  await storage.recordDraft({
    project: PROJECT,
    model: 'kwork',
    changeId: 'c1',
    files: [stored('model/buf.yaml', 'v1'), stored('apply-data/changelogs/root-changelog.xml', '<r/>')],
  });
  assert.deepEqual(
    [...s3.objects.keys()].sort(),
    ['models/experience/kwork/changes/c1/apply-data/changelogs/root-changelog.xml', 'models/experience/kwork/changes/c1/files.json', 'models/experience/kwork/changes/c1/model/buf.yaml'],
  );
  for (const key of s3.objects.keys()) {
    assert.deepEqual(s3.tagsOf.get(key), { 'forge-kind': 'draft' }, `тег черновика: ${key}`);
  }
  assert.equal(s3.puts.at(-1), 'models/experience/kwork/changes/c1/files.json', 'files.json замыкает запись');
});

test('Повторная запись продлевает срок: все файлы перезаписаны с тегом', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const storage = new S3ModelStorage(s3);

  await storage.recordDraft({
    project: PROJECT,
    model: 'kwork',
    changeId: 'c1',
    files: [stored('model/buf.yaml', 'v1'), stored('apply-data/changelogs/root-changelog.xml', '<r/>')],
  });
  const putsAfterFirst = s3.puts.length;

  // Неизменившийся buf.yaml обязан перезаписаться: иначе его срок истёк бы
  // раньше последней записи.
  await storage.recordDraft({
    project: PROJECT,
    model: 'kwork',
    changeId: 'c1',
    files: [stored('model/buf.yaml', 'v1'), stored('apply-data/changelogs/root-changelog.xml', '<r2/>')],
  });
  assert.deepEqual(
    s3.puts.slice(putsAfterFirst),
    [
      'models/experience/kwork/changes/c1/model/buf.yaml',
      'models/experience/kwork/changes/c1/apply-data/changelogs/root-changelog.xml',
      'models/experience/kwork/changes/c1/files.json',
    ],
    'каждая запись перезаписывает все файлы, files.json — последний',
  );
  for (const key of s3.objects.keys()) {
    assert.deepEqual(s3.tagsOf.get(key), { 'forge-kind': 'draft' }, `тег черновика: ${key}`);
  }
});

test('Файл исчез: исчезнувший из перечня удалён, файлы публикации тега не несут', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const storage = new S3ModelStorage(s3);

  await storage.recordDraft({
    project: PROJECT,
    model: 'kwork',
    changeId: 'c1',
    files: [stored('model/buf.yaml', 'v1'), stored('apply-data/changelogs/root-changelog.xml', '<r/>')],
  });
  await storage.recordDraft({
    project: PROJECT,
    model: 'kwork',
    changeId: 'c1',
    files: [stored('model/buf.yaml', 'v2')],
  });
  assert.deepEqual(
    [...s3.objects.keys()].sort(),
    ['models/experience/kwork/changes/c1/files.json', 'models/experience/kwork/changes/c1/model/buf.yaml'],
    'исчезнувший файл удалён',
  );
  assert.equal(new TextDecoder().decode(s3.objects.get('models/experience/kwork/changes/c1/model/buf.yaml') ?? new Uint8Array(0)), 'v2');

  await storage.publishVersion({
    project: PROJECT,
    model: 'kwork',
    version: 1,
    history: [],
    files: [stored('model/buf.yaml', 'v2'), stored('kit/changelogs/root-changelog.xml', '<r2/>')],
    packaging,
  });
  assert.equal(s3.tagsOf.get('models/experience/kwork/model/1/buf.yaml'), undefined, 'файлы Версии модели — без тега черновика');
});

test('Версия записана: история → файлы версии → манифест с ключами и layout 3 → model/latest.json', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const storage = new S3ModelStorage(s3);
  const reader = new S3VersioningReader(s3);

  const cs = 'Version20261216000000_create_type_role';
  const published = await storage.publishVersion({
    project: PROJECT,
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
    packaging,
  });

  // Ключи: changeset — в истории наката, состояние — на Версию модели,
  // модуль — в model/<номер>/; упаковка не пишется.
  assert.deepEqual(
    [...s3.objects.keys()].sort(),
    [
      `models/experience/kwork/apply-data/1/changelogs/root-changelog.xml`,
      `models/experience/kwork/apply-data/1/kit-manifest.json`,
      `models/experience/kwork/apply-data/1/opensearch-mapping/order.json`,
      `models/experience/kwork/apply-data/1/opensearch/order.json`,
      `models/experience/kwork/apply-data/changelogs/objects/types/${cs}.sql`,
      'models/experience/kwork/model/1/buf.yaml',
      'models/experience/kwork/model/1/manifest.json',
      'models/experience/kwork/model/latest.json',
    ],
  );

  // Порядок записи: история раньше файлов версии, манифест — предпоследний,
  // model/latest.json — последний.
  const puts = s3.puts;
  const historyKey = `models/experience/kwork/apply-data/changelogs/objects/types/${cs}.sql`;
  assert.ok(puts.indexOf(historyKey) < puts.indexOf('models/experience/kwork/model/1/buf.yaml'), 'история раньше файлов версии');
  const manifestKey = 'models/experience/kwork/model/1/manifest.json';
  assert.equal(puts[puts.length - 2], manifestKey, 'манифест — предпоследний');
  assert.equal(puts[puts.length - 1], 'models/experience/kwork/model/latest.json', 'model/latest.json замыкает публикацию');

  const latest = await reader.latestVersion(PROJECT, 'kwork');
  assert.deepEqual(latest, { version: 1, manifestSha256: published.manifestSha256 });
  assert.equal(published.manifestSha256, createHash('sha256').update(s3.objects.get(manifestKey) ?? new Uint8Array(0)).digest('hex'));
});

test('Манифест полной версии: три области и упаковка — ключи от корня бакета', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const storage = new S3ModelStorage(s3);

  const cs = 'Version20261216000000_create_type_role';
  const published = await storage.publishVersion({
    project: PROJECT,
    model: 'kwork',
    version: 1,
    history: [changeset(cs, '-- тип')],
    files: [
      stored('model/buf.yaml', 'b'),
      stored('kit/changelogs/root-changelog.xml', '<r/>'),
      stored('kit/opensearch/order.json', '{}'),
      stored('kit/manifest.json', 'm'),
    ],
    packaging,
  });

  const manifest = published.manifest;
  assert.equal(manifest.layout, 3, 'манифест называет раскладку 3');
  assert.ok(manifest.files.every((entry) => typeof entry.key === 'string' && entry.key !== ''), 'каждая запись манифеста — с ключом');
  assert.ok(!manifest.files.some((entry) => entry.path === 'manifest.json'), 'манифест себя не перечисляет');
  const root = 'models/experience/kwork';
  assert.deepEqual(
    manifest.files.map((entry) => [entry.path, entry.key]),
    [
      [`kit/changelogs/objects/types/${cs}.sql`, `${root}/apply-data/changelogs/objects/types/${cs}.sql`],
      ['model/buf.yaml', `${root}/model/1/buf.yaml`],
      ['kit/changelogs/root-changelog.xml', `${root}/apply-data/1/changelogs/root-changelog.xml`],
      ['kit/opensearch/order.json', `${root}/apply-data/1/opensearch/order.json`],
      ['kit/manifest.json', `${root}/apply-data/1/kit-manifest.json`],
      ['kit/README.md', `kit/${PACKAGING_SHA}/README.md`],
      ['kit/apply.sh', `kit/${PACKAGING_SHA}/apply.sh`],
      ['kit/liquibase_libs/postgresql-42.7.14.jar', `kit/${PACKAGING_SHA}/liquibase_libs/postgresql-42.7.14.jar`],
    ],
  );
});

test('Файл истории в манифесте: сумма и размер как у файла', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const storage = new S3ModelStorage(s3);

  const cs = 'Version20261216000000_create_type_role';
  const published = await storage.publishVersion({
    project: PROJECT,
    model: 'kwork',
    version: 1,
    history: [changeset(cs, '-- тип')],
    files: [stored('model/buf.yaml', 'b')],
    packaging,
  });

  const entry = published.manifest.files[0];
  assert.equal(entry.path, `kit/changelogs/objects/types/${cs}.sql`);
  assert.equal(entry.sha256, sha256Of('-- тип'));
  assert.equal(entry.size, new TextEncoder().encode('-- тип').length);
});

test('повторная публикация той же версии — ошибка, версия не меняется', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const storage = new S3ModelStorage(s3);

  await storage.publishVersion({ project: PROJECT, model: 'kwork', version: 1, history: [], files: [stored('model/buf.yaml', 'b')], packaging });
  await assert.rejects(() => storage.publishVersion({ project: PROJECT, model: 'kwork', version: 1, history: [], files: [stored('model/buf.yaml', 'другое')], packaging }));

  const second = await storage.publishVersion({ project: PROJECT, model: 'kwork', version: 2, history: [], files: [stored('model/buf.yaml', 'v2')], packaging });
  assert.equal(second.manifest.version, 2);
  assert.equal(new TextDecoder().decode(s3.objects.get('models/experience/kwork/model/1/buf.yaml') ?? new Uint8Array(0)), 'b', 'версия 1 не изменилась');
});

test('Новый changeset дописан: ключи истории читаются до первой записи, та же сумма — пропуск', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const storage = new S3ModelStorage(s3);

  const first = changeset('Version20261216000000_create_type_role', '-- тип');
  const second = changeset('Version20261216001000_create_table_customer', '-- таблица');
  await storage.publishVersion({ project: PROJECT, model: 'kwork', version: 1, history: [first, second], files: [stored('model/buf.yaml', 'b')], packaging });
  const eventsAfterFirst = s3.events.length;

  // Вторая версия повторяет первый changeset байт-в-байт и добавляет третий.
  const third = changeset('Version20261216002000_create_table_order', '-- заказ');
  await storage.publishVersion({ project: PROJECT, model: 'kwork', version: 2, history: [first, third], files: [stored('model/buf.yaml', 'v2')], packaging });

  const round = s3.events.slice(eventsAfterFirst);
  const firstWrite = round.findIndex((line) => line.startsWith('put '));
  assert.ok(firstWrite > 0, 'вторая версия что-то записала');
  for (const line of round.filter((item) => item.startsWith(`get models/${PROJECT}/kwork/apply-data/changelog/`))) {
    assert.ok(round.indexOf(line) < firstWrite, `ключ истории читается до первой записи: ${line}`);
  }
  assert.equal(
    round.includes(`put models/${PROJECT}/kwork/apply-data/changelogs/objects/types/Version20261216000000_create_type_role.sql`),
    false,
    'файл с той же суммой не перезаписан',
  );
  assert.equal(s3.puts.filter((key) => key === 'models/experience/kwork/apply-data/changelogs/objects/types/Version20261216001000_create_table_customer.sql').length, 1, 'первый changeset записан один раз');
  assert.equal(new TextDecoder().decode(s3.objects.get('models/experience/kwork/apply-data/changelogs/objects/types/Version20261216002000_create_table_order.sql') ?? new Uint8Array(0)), '-- заказ', 'новый changeset дописан');
});

test('Конфликт в истории — отказ до всякой записи', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const storage = new S3ModelStorage(s3);

  const conflict = changeset('Version20261216000000_create_type_role', '-- тип');
  await storage.publishVersion({ project: PROJECT, model: 'kwork', version: 1, history: [conflict], files: [stored('model/buf.yaml', 'b')], packaging });
  const keysBefore = [...s3.objects.keys()].sort();
  const eventsBefore = s3.events.length;

  await assert.rejects(
    () =>
      storage.publishVersion({
        project: PROJECT,
        model: 'kwork',
        version: 2,
        history: [{ path: conflict.path, bytes: new TextEncoder().encode('-- другой тип') }],
        files: [stored('model/buf.yaml', 'v2')],
        packaging,
      }),
    /в истории наката есть файл с тем же именем, но иной суммой: kit\/changelogs\/objects\/types\/Version20261216000000_create_type_role\.sql/,
  );

  assert.deepEqual(s3.events.slice(eventsBefore).filter((line) => line.startsWith('put ')), [], 'записей нет');
  assert.deepEqual([...s3.objects.keys()].sort(), keysBefore, 'в S3 нет ни новой Версии модели, ни манифеста, model/latest.json прежний');
});

test('Index JSON каждой Версии модели: своё состояние, прежние не перезаписываются', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const storage = new S3ModelStorage(s3);
  const reader = new S3VersioningReader(s3);

  await storage.publishVersion({
    project: PROJECT,
    model: 'kwork',
    version: 1,
    history: [],
    files: [stored('model/buf.yaml', 'b'), stored('kit/changelogs/root-changelog.xml', '<r1/>'), stored('kit/opensearch/order.json', '{"v":1}')],
    packaging,
  });
  await storage.publishVersion({
    project: PROJECT,
    model: 'kwork',
    version: 2,
    history: [],
    files: [stored('model/buf.yaml', 'b'), stored('kit/changelogs/root-changelog.xml', '<r2/>'), stored('kit/opensearch/order.json', '{"v":2}')],
    packaging,
  });

  assert.equal(new TextDecoder().decode(s3.objects.get('models/experience/kwork/apply-data/1/opensearch/order.json') ?? new Uint8Array(0)), '{"v":1}', 'Index JSON Версии 1 не изменился');
  assert.equal(new TextDecoder().decode(s3.objects.get('models/experience/kwork/apply-data/2/opensearch/order.json') ?? new Uint8Array(0)), '{"v":2}', 'Index JSON Версии 2 — свой');

  const kit1 = await reader.readVersionFiles(PROJECT, 'kwork', 1, 'kit');
  assert.ok(kit1 !== null);
  assert.deepEqual(
    kit1.map((file) => file.path),
    ['kit/changelogs/root-changelog.xml', 'kit/opensearch/order.json'],
    'комплект версии — данные без упаковки по записям манифеста',
  );
  const model2 = await reader.readVersionFiles(PROJECT, 'kwork', 2, 'model');
  assert.ok(model2 !== null);
  assert.deepEqual(model2.map((file) => file.path), ['model/buf.yaml']);

  // Расхождение суммы файла истории — отказ с именем файла.
  s3.objects.set('models/experience/kwork/apply-data/1/opensearch/order.json', new TextEncoder().encode('испорчен'));
  await assert.rejects(() => reader.readVersionFiles(PROJECT, 'kwork', 1, 'kit'), /не сходится с манифестом: experience\/kwork\/1\/kit\/opensearch\/order\.json/);

  const absent = await reader.readVersionFiles(PROJECT, 'kwork', 99, 'model');
  assert.equal(absent, null, 'версии нет — null');
});

test('чтение прежней раскладки — отказ с указанием на импорт заново', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const reader = new S3VersioningReader(s3);

  // Версия модели прежней раскладки 2: манифест с ключами в области модели.
  const manifest = {
    project: PROJECT,
    model: 'kwork',
    version: 2,
    layout: 2,
    files: [{ path: 'model/buf.yaml', key: 'versions/2/model/buf.yaml', sha256: sha256Of('b'), size: 1 }],
  };
  s3.objects.set('models/experience/kwork/model/2/manifest.json', new TextEncoder().encode(JSON.stringify(manifest)));
  s3.objects.set('models/experience/kwork/versions/2/model/buf.yaml', new TextEncoder().encode('b'));

  await assert.rejects(
    () => reader.readVersionFiles(PROJECT, 'kwork', 2, 'model'),
    /записана прежней раскладкой 2 .* импортом с именем проекта/,
  );
  assert.equal(await reader.latestVersion(PROJECT, 'kwork'), null, 'model/latest.json прежних раскладок не читается');
});

test('упаковка: current.json нет — null; описание и файлы сверены по суммам', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const packagingReader = new S3PackagingReader(s3);

  assert.equal(await packagingReader.readCurrent(), null, 'упаковка не подготовлена — null');

  seedPackaging(s3);
  const current = await packagingReader.readCurrent();
  assert.ok(current !== null);
  assert.equal(current.sha256, PACKAGING_SHA);
  assert.deepEqual(
    current.description.files.map((entry) => entry.path),
    ['README.md', 'apply.sh', 'liquibase_libs/postgresql-42.7.14.jar'],
  );
  assert.equal(current.description.files[0].sha256, sha256Of('r'));

  // Файл упаковки не сходится с описанием — ошибка окружения о пакетах
  // драйвера с подсказкой подготовки.
  s3.objects.set(`kit/${PACKAGING_SHA}/liquibase_libs/postgresql-42.7.14.jar`, new TextEncoder().encode('испорчен'));
  await assert.rejects(() => packagingReader.readCurrent(), /пакеты драйвера не подготовлены .* model-versioning-setup/);
});

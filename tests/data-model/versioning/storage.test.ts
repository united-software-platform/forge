// Задача 4.3 изменения s3-layout-4: хранилище по раскладке S3 на заглушке
// клиента — зеркало черновика с удалением исчезнувших файлов; публикация:
// новые changeset — в дерево Liquibase после чтения каждого ключа, корневой
// changelog, Index JSON и дополнения mapping — на места opensearch/v1/,
// модуль — в model/ без папки версии с удалением исчезнувших по прежнему
// манифесту, манифест — последним в корень адреса; model/latest.json
// не пишется. Читатель читает манифест в корне адреса и отвергает иную
// раскладку. Сценарии: «Дерево целиком», «Без папок версии», «Модуль без
// папки версии», «Файл модуля исчез», «Обновление на месте», «Новый
// changeset дописан», «Конфликт в истории», «Прежние объекты не тронуты».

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

// Черновик живёт семь дней — каждый объект записи помечен тегом
// forge-kind=draft, каждая запись перезаписывает все файлы (срок —
// от последней записи), files.json замыкает запись.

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
    history: [],
    files: [stored('model/buf.yaml', 'v2'), stored('kit/changelogs/root-changelog.xml', '<r2/>')],
    packaging,
  });
  assert.equal(s3.tagsOf.get('models/experience/kwork/model/buf.yaml'), undefined, 'файлы Версии модели — без тега черновика');
});

test('Дерево целиком: changeset и корневой changelog — одним деревом Liquibase, манифест в корне адреса', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const storage = new S3ModelStorage(s3);
  const reader = new S3VersioningReader(s3);

  const cs = 'Version20261216000000_create_type_role';
  const published = await storage.publishVersion({
    project: PROJECT,
    model: 'kwork',
    history: [changeset(cs, '-- тип')],
    files: [
      stored('model/buf.yaml', 'b'),
      stored('kit/changelogs/root-changelog.xml', '<r/>'),
      stored('kit/opensearch/order.json', '{}'),
      stored('kit/opensearch-mapping/order.json', '{"свойство":1}'),
    ],
    packaging,
  });

  // Сценарий «Дерево целиком»: root-changelog.xml и objects/ рядом —
  // одно дерево apply-data/liquibase/changelogs/.
  assert.deepEqual(
    [...s3.objects.keys()].filter((key) => key.startsWith('models/experience/kwork/')).sort(),
    [
      'models/experience/kwork/apply-data/liquibase/changelogs/objects/types/Version20261216000000_create_type_role.sql',
      'models/experience/kwork/apply-data/liquibase/changelogs/root-changelog.xml',
      'models/experience/kwork/apply-data/opensearch/v1/mapping/order.json',
      'models/experience/kwork/apply-data/opensearch/v1/order.json',
      'models/experience/kwork/manifest.json',
      'models/experience/kwork/model/buf.yaml',
    ],
  );

  // Порядок записи: история раньше файлов версии, манифест — последний.
  const puts = s3.puts;
  const historyKey = 'models/experience/kwork/apply-data/liquibase/changelogs/objects/types/Version20261216000000_create_type_role.sql';
  assert.ok(puts.indexOf(historyKey) < puts.indexOf('models/experience/kwork/model/buf.yaml'), 'история раньше файлов версии');
  assert.equal(puts[puts.length - 1], 'models/experience/kwork/manifest.json', 'манифест замыкает публикацию');

  // Манифест: layout 4, версия v1, записи — пути от корня бакета, себя
  // не перечисляет, упаковку перечисляет путями kit/<сумма>/.
  const manifest = published.manifest;
  assert.equal(manifest.layout, 4, 'манифест называет раскладку 4');
  assert.equal(manifest.version, 'v1');
  assert.ok(!manifest.files.some((entry) => entry.path.endsWith('/manifest.json')), 'манифест себя не перечисляет');
  const root = 'models/experience/kwork';
  assert.deepEqual(
    manifest.files.map((entry) => entry.path),
    [
      `${root}/apply-data/liquibase/changelogs/objects/types/${cs}.sql`,
      `${root}/model/buf.yaml`,
      `${root}/apply-data/liquibase/changelogs/root-changelog.xml`,
      `${root}/apply-data/opensearch/v1/order.json`,
      `${root}/apply-data/opensearch/v1/mapping/order.json`,
      `kit/${PACKAGING_SHA}/README.md`,
      `kit/${PACKAGING_SHA}/apply.sh`,
      `kit/${PACKAGING_SHA}/liquibase_libs/postgresql-42.7.14.jar`,
    ],
  );

  const current = await reader.readManifest(PROJECT, 'kwork');
  assert.ok(current !== null);
  assert.equal(current.manifestSha256, published.manifestSha256);
  assert.equal(current.manifestSha256, createHash('sha256').update(s3.objects.get('models/experience/kwork/manifest.json') ?? new Uint8Array(0)).digest('hex'));
});

test('Без папок версии: в apply-data/liquibase один каталог changelogs, model/latest.json не пишется', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const storage = new S3ModelStorage(s3);

  await storage.publishVersion({
    project: PROJECT,
    model: 'kwork',
    history: [changeset('Version20261216000000_create_type_role', '-- тип')],
    files: [stored('model/buf.yaml', 'b'), stored('kit/changelogs/root-changelog.xml', '<r/>')],
    packaging,
  });

  // Сценарий «Без папок версии»: в apply-data/liquibase/ один каталог
  // changelogs; каталогов, названных номером или версией модели, нет;
  // model/latest.json не пишется.
  const keys = [...s3.objects.keys()];
  assert.deepEqual(
    [...new Set(
      keys
        .filter((key) => key.startsWith('models/experience/kwork/apply-data/liquibase/'))
        .map((key) => key.slice('models/experience/kwork/apply-data/liquibase/'.length).split('/')[0]),
    )],
    ['changelogs'],
  );
  assert.equal(keys.includes('models/experience/kwork/model/latest.json'), false, 'model/latest.json не пишется');
  assert.ok(keys.every((key) => !/\/model\/v?\d+\//.test(key)), 'папок версии у модуля нет');
});

test('Модуль без папки версии: buf.yaml и прото — в model/, reader читает области по манифесту', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const storage = new S3ModelStorage(s3);
  const reader = new S3VersioningReader(s3);

  await storage.publishVersion({
    project: PROJECT,
    model: 'kwork',
    history: [changeset('Version20261216000000_create_type_role', '-- тип')],
    files: [
      stored('model/buf.yaml', 'b'),
      stored('model/proto/experience/kwork/v1/kwork.proto', 'syntax'),
      stored('model/vendor/googleapis/google/type/date.proto', 'дата'),
      stored('kit/changelogs/root-changelog.xml', '<r/>'),
      stored('kit/opensearch/kwork.json', '{}'),
    ],
    packaging,
  });

  // Сценарий «Модуль без папки версии».
  assert.ok(s3.objects.has('models/experience/kwork/model/buf.yaml'));
  assert.ok(s3.objects.has('models/experience/kwork/model/proto/experience/kwork/v1/kwork.proto'));
  assert.equal([...s3.objects.keys()].filter((key) => /^models\/experience\/kwork\/model\/[^/]+\/$/.test(key)).length, 0);

  const modelArea = await reader.readAreaFiles(PROJECT, 'kwork', 'model');
  assert.ok(modelArea !== null);
  assert.deepEqual(
    modelArea.map((file) => file.path).sort(),
    ['model/buf.yaml', 'model/proto/experience/kwork/v1/kwork.proto', 'model/vendor/googleapis/google/type/date.proto'],
  );

  const kitArea = await reader.readAreaFiles(PROJECT, 'kwork', 'kit');
  assert.ok(kitArea !== null);
  assert.deepEqual(
    kitArea.map((file) => file.path).sort(),
    ['kit/changelogs/objects/types/Version20261216000000_create_type_role.sql', 'kit/changelogs/root-changelog.xml', 'kit/opensearch/kwork.json'],
  );

  // Расхождение суммы файла — отказ с именем файла; манифеста нет — null.
  s3.objects.set('models/experience/kwork/apply-data/opensearch/v1/kwork.json', new TextEncoder().encode('испорчен'));
  await assert.rejects(() => reader.readAreaFiles(PROJECT, 'kwork', 'kit'), /не сходится с манифестом: experience\/kwork\/models\/experience\/kwork\/apply-data\/opensearch\/v1\/kwork\.json/);

  const absent = await reader.readManifest(PROJECT, 'orders');
  assert.equal(absent, null, 'манифеста нет — null');
});

test('Файл модуля исчез: запись model/ прежнего манифеста, которой нет в новой, удалена', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const storage = new S3ModelStorage(s3);

  await storage.publishVersion({
    project: PROJECT,
    model: 'kwork',
    history: [],
    files: [
      stored('model/buf.yaml', 'b'),
      stored('model/proto/experience/kwork/v1/kwork.proto', 'первая'),
      stored('kit/changelogs/root-changelog.xml', '<r/>'),
    ],
    packaging,
  });

  // Сценарий «Файл модуля исчез»: файл модуля удалён из рабочего каталога —
  // публикации его нет, манифест не перечисляет.
  const second = await storage.publishVersion({
    project: PROJECT,
    model: 'kwork',
    history: [],
    files: [
      stored('model/buf.yaml', 'b'),
      stored('kit/changelogs/root-changelog.xml', '<r2/>'),
    ],
    packaging,
  });

  assert.equal(s3.objects.has('models/experience/kwork/model/proto/experience/kwork/v1/kwork.proto'), false, 'исчезнувший файл модуля удалён');
  assert.ok(!second.manifest.files.some((entry) => entry.path.endsWith('.proto')), 'манифест его не перечисляет');
});

test('Обновление на месте: корневой changelog и Index JSON перезаписаны, второго файла индекса в v1 нет', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const storage = new S3ModelStorage(s3);

  await storage.publishVersion({
    project: PROJECT,
    model: 'kwork',
    history: [changeset('Version20261216000000_create_type_role', '-- тип')],
    files: [stored('model/buf.yaml', 'b'), stored('kit/changelogs/root-changelog.xml', '<r1/>'), stored('kit/opensearch/order.json', '{"v":1}')],
    packaging,
  });
  await storage.publishVersion({
    project: PROJECT,
    model: 'kwork',
    history: [changeset('Version20261216000000_create_type_role', '-- тип')],
    files: [stored('model/buf.yaml', 'b'), stored('kit/changelogs/root-changelog.xml', '<r2/>'), stored('kit/opensearch/order.json', '{"v":2}'), stored('kit/opensearch-mapping/order.json', '{"vip":1}')],
    packaging,
  });

  assert.equal(new TextDecoder().decode(s3.objects.get('models/experience/kwork/apply-data/liquibase/changelogs/root-changelog.xml') ?? new Uint8Array(0)), '<r2/>', 'корневой changelog перезаписан');
  assert.equal(new TextDecoder().decode(s3.objects.get('models/experience/kwork/apply-data/opensearch/v1/order.json') ?? new Uint8Array(0)), '{"v":2}', 'Index JSON перезаписан');
  const indexFiles = [...s3.objects.keys()].filter((key) => key.startsWith('models/experience/kwork/apply-data/opensearch/v1/') && !key.includes('/mapping/'));
  assert.deepEqual(indexFiles, ['models/experience/kwork/apply-data/opensearch/v1/order.json'], 'второго файла индекса в v1/ нет');
  assert.ok(s3.objects.has('models/experience/kwork/apply-data/opensearch/v1/mapping/order.json'), 'дополнение mapping записано');
});

test('Новый changeset дописан: ключи истории читаются до первой записи, та же сумма — пропуск', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const storage = new S3ModelStorage(s3);

  const first = changeset('Version20261216000000_create_type_role', '-- тип');
  const second = changeset('Version20261216001000_create_table_customer', '-- таблица');
  await storage.publishVersion({ project: PROJECT, model: 'kwork', history: [first, second], files: [stored('model/buf.yaml', 'b')], packaging });
  const eventsAfterFirst = s3.events.length;

  // Вторая публикация повторяет первый changeset байт-в-байт и добавляет третий.
  const third = changeset('Version20261216002000_create_table_order', '-- заказ');
  await storage.publishVersion({ project: PROJECT, model: 'kwork', history: [first, third], files: [stored('model/buf.yaml', 'v2')], packaging });

  const round = s3.events.slice(eventsAfterFirst);
  const firstWrite = round.findIndex((line) => line.startsWith('put '));
  assert.ok(firstWrite > 0, 'вторая публикация что-то записала');
  for (const line of round.filter((item) => item.startsWith(`get models/${PROJECT}/kwork/apply-data/liquibase/changelogs/objects/`))) {
    assert.ok(round.indexOf(line) < firstWrite, `ключ истории читается до первой записи: ${line}`);
  }
  assert.equal(
    round.includes('put models/experience/kwork/apply-data/liquibase/changelogs/objects/types/Version20261216000000_create_type_role.sql'),
    false,
    'файл с той же суммой не перезаписан',
  );
  assert.equal(s3.puts.filter((key) => key === 'models/experience/kwork/apply-data/liquibase/changelogs/objects/types/Version20261216001000_create_table_customer.sql').length, 1, 'первый changeset записан один раз');
  assert.equal(new TextDecoder().decode(s3.objects.get('models/experience/kwork/apply-data/liquibase/changelogs/objects/types/Version20261216002000_create_table_order.sql') ?? new Uint8Array(0)), '-- заказ', 'новый changeset дописан');
});

test('Конфликт в истории — отказ до всякой записи', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const storage = new S3ModelStorage(s3);

  const conflict = changeset('Version20261216000000_create_type_role', '-- тип');
  await storage.publishVersion({ project: PROJECT, model: 'kwork', history: [conflict], files: [stored('model/buf.yaml', 'b')], packaging });
  const keysBefore = [...s3.objects.keys()].sort();
  const eventsBefore = s3.events.length;

  await assert.rejects(
    () =>
      storage.publishVersion({
        project: PROJECT,
        model: 'kwork',
        history: [{ path: conflict.path, bytes: new TextEncoder().encode('-- другой тип') }],
        files: [stored('model/buf.yaml', 'v2')],
        packaging,
      }),
    /в истории наката есть файл с тем же именем, но иной суммой: kit\/changelogs\/objects\/types\/Version20261216000000_create_type_role\.sql/,
  );

  assert.deepEqual(s3.events.slice(eventsBefore).filter((line) => line.startsWith('put ')), [], 'записей нет');
  assert.deepEqual([...s3.objects.keys()].sort(), keysBefore, 'в S3 ничего не изменилось, манифест прежний');
});

test('Прежние объекты не тронуты: публикация раскладки 4 не трогает объекты прежних раскладок', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const storage = new S3ModelStorage(s3);

  // Объекты прежних публикаций: model/<номер>/, apply-data/<номер>/,
  // apply-data/changelogs/ и model/latest.json раскладки 3.
  const former = new Map<string, Uint8Array>([
    ['models/experience/kwork/model/1/manifest.json', new TextEncoder().encode('{"layout":3}')],
    ['models/experience/kwork/model/1/buf.yaml', new TextEncoder().encode('прежний')],
    ['models/experience/kwork/apply-data/1/changelogs/root-changelog.xml', new TextEncoder().encode('<r1/>')],
    ['models/experience/kwork/apply-data/changelogs/objects/types/old.sql', new TextEncoder().encode('-- старое')],
    ['models/experience/kwork/model/latest.json', new TextEncoder().encode('{"version":1}')],
  ]);
  for (const [key, bytes] of former) {
    s3.objects.set(key, bytes);
  }

  await storage.publishVersion({
    project: PROJECT,
    model: 'kwork',
    history: [changeset('Version20261216000000_create_type_role', '-- тип')],
    files: [stored('model/buf.yaml', 'новый'), stored('kit/changelogs/root-changelog.xml', '<r/>')],
    packaging,
  });

  for (const [key, bytes] of former) {
    assert.deepEqual(s3.objects.get(key), bytes, `прежний объект не тронут: ${key}`);
  }
});

test('чтение манифеста иной раскладки — отказ', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const reader = new S3VersioningReader(s3);

  const manifest = {
    project: PROJECT,
    model: 'kwork',
    version: 2,
    layout: 3,
    files: [],
  };
  s3.objects.set('models/experience/kwork/manifest.json', new TextEncoder().encode(JSON.stringify(manifest)));

  await assert.rejects(
    () => reader.readManifest(PROJECT, 'kwork'),
    /называет неподерживаемую раскладку 3 .* обновите Рабочий процесс/,
  );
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

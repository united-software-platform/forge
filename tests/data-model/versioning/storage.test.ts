// Задача 2.1 изменения apply-data-per-project: хранилище по раскладке 5
// на заглушке клиента — адрес проекта, модели — пакеты одного модуля.
// Зеркало черновика с удалением исчезнувших файлов; публикация: новые
// changeset — в дерево Liquibase после чтения каждого ключа, корневой
// changelog, Index JSON и дополнения mapping — на места opensearch/v1/,
// модуль — в model/ без папки версии с удалением исчезнувших по прежнему
// манифесту, манифест — последним в корень адреса проекта; модель в
// манифесте нет, layout 5. Вторая модель проекта дописывает свой changeset
// в то же дерево. Читатель читает манифест проекта и отвергает иную
// раскладку. Сценарии: «Дерево целиком», «Без папок версии», «Модуль без
// папки версии», «Файл модуля исчез», «Обновление на месте», «Новый
// changeset дописан», «Конфликт в истории», «Прежние объекты не тронуты»,
// «Вторая модель проекта», «История общая для моделей проекта».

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
/** Корень адреса проекта — models/experience, без уровня модели. */
const ROOT = `models/${PROJECT}`;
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
    changeId: 'c1',
    files: [stored('model/buf.yaml', 'v1'), stored('apply-data/changelogs/root-changelog.xml', '<r/>')],
  });
  assert.deepEqual(
    [...s3.objects.keys()].sort(),
    [`${ROOT}/changes/c1/apply-data/changelogs/root-changelog.xml`, `${ROOT}/changes/c1/files.json`, `${ROOT}/changes/c1/model/buf.yaml`],
  );
  for (const key of s3.objects.keys()) {
    assert.deepEqual(s3.tagsOf.get(key), { 'forge-kind': 'draft' }, `тег черновика: ${key}`);
  }
  assert.equal(s3.puts.at(-1), `${ROOT}/changes/c1/files.json`, 'files.json замыкает запись');
});

test('Повторная запись продлевает срок: все файлы перезаписаны с тегом', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const storage = new S3ModelStorage(s3);

  await storage.recordDraft({
    project: PROJECT,
    changeId: 'c1',
    files: [stored('model/buf.yaml', 'v1'), stored('apply-data/changelogs/root-changelog.xml', '<r/>')],
  });
  const putsAfterFirst = s3.puts.length;

  // Неизменившийся buf.yaml обязан перезаписаться: иначе его срок истёк бы
  // раньше последней записи.
  await storage.recordDraft({
    project: PROJECT,
    changeId: 'c1',
    files: [stored('model/buf.yaml', 'v1'), stored('apply-data/changelogs/root-changelog.xml', '<r2/>')],
  });
  assert.deepEqual(
    s3.puts.slice(putsAfterFirst),
    [
      `${ROOT}/changes/c1/model/buf.yaml`,
      `${ROOT}/changes/c1/apply-data/changelogs/root-changelog.xml`,
      `${ROOT}/changes/c1/files.json`,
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
    changeId: 'c1',
    files: [stored('model/buf.yaml', 'v1'), stored('apply-data/changelogs/root-changelog.xml', '<r/>')],
  });
  await storage.recordDraft({
    project: PROJECT,
    changeId: 'c1',
    files: [stored('model/buf.yaml', 'v2')],
  });
  assert.deepEqual(
    [...s3.objects.keys()].sort(),
    [`${ROOT}/changes/c1/files.json`, `${ROOT}/changes/c1/model/buf.yaml`],
    'исчезнувший файл удалён',
  );
  assert.equal(new TextDecoder().decode(s3.objects.get(`${ROOT}/changes/c1/model/buf.yaml`) ?? new Uint8Array(0)), 'v2');

  await storage.publishVersion({
    project: PROJECT,
    history: [],
    files: [stored('model/buf.yaml', 'v2'), stored('kit/changelogs/root-changelog.xml', '<r2/>')],
    packaging,
  });
  assert.equal(s3.tagsOf.get(`${ROOT}/model/buf.yaml`), undefined, 'файлы Версии модели — без тега черновика');
});

test('Дерево целиком: changeset и корневой changelog — одним деревом Liquibase, манифест в корне адреса проекта', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const storage = new S3ModelStorage(s3);
  const reader = new S3VersioningReader(s3);

  const cs = 'Version20261216000000_create_type_role';
  const published = await storage.publishVersion({
    project: PROJECT,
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
  // одно дерево apply-data/liquibase/changelogs/ проекта.
  assert.deepEqual(
    [...s3.objects.keys()].filter((key) => key.startsWith(`${ROOT}/`)).sort(),
    [
      `${ROOT}/apply-data/liquibase/changelogs/objects/types/Version20261216000000_create_type_role.sql`,
      `${ROOT}/apply-data/liquibase/changelogs/root-changelog.xml`,
      `${ROOT}/apply-data/opensearch/v1/mapping/order.json`,
      `${ROOT}/apply-data/opensearch/v1/order.json`,
      `${ROOT}/manifest.json`,
      `${ROOT}/model/buf.yaml`,
    ],
  );

  // Порядок записи: история раньше файлов версии, манифест — последний.
  const puts = s3.puts;
  const historyKey = `${ROOT}/apply-data/liquibase/changelogs/objects/types/Version20261216000000_create_type_role.sql`;
  assert.ok(puts.indexOf(historyKey) < puts.indexOf(`${ROOT}/model/buf.yaml`), 'история раньше файлов версии');
  assert.equal(puts[puts.length - 1], `${ROOT}/manifest.json`, 'манифест замыкает публикацию');

  // Манифест: layout 5, без model, версия v1, записи — пути от корня
  // бакета, себя не перечисляет, упаковку перечисляет путями kit/<сумма>/.
  const manifest = published.manifest;
  assert.equal(manifest.layout, 5, 'манифест называет раскладку 5');
  assert.equal('model' in manifest, false, 'поля model в манифесте нет');
  assert.equal(manifest.version, 'v1');
  assert.ok(!manifest.files.some((entry) => entry.path.endsWith('/manifest.json')), 'манифест себя не перечисляет');
  assert.deepEqual(
    manifest.files.map((entry) => entry.path),
    [
      `${ROOT}/apply-data/liquibase/changelogs/objects/types/${cs}.sql`,
      `${ROOT}/model/buf.yaml`,
      `${ROOT}/apply-data/liquibase/changelogs/root-changelog.xml`,
      `${ROOT}/apply-data/opensearch/v1/order.json`,
      `${ROOT}/apply-data/opensearch/v1/mapping/order.json`,
      `kit/${PACKAGING_SHA}/README.md`,
      `kit/${PACKAGING_SHA}/apply.sh`,
      `kit/${PACKAGING_SHA}/liquibase_libs/postgresql-42.7.14.jar`,
    ],
  );

  const current = await reader.readManifest(PROJECT);
  assert.ok(current !== null);
  assert.equal(current.manifestSha256, published.manifestSha256);
  assert.equal(current.manifestSha256, createHash('sha256').update(s3.objects.get(`${ROOT}/manifest.json`) ?? new Uint8Array(0)).digest('hex'));
});

test('Без папок версии: в apply-data/liquibase один каталог changelogs, model/latest.json не пишется', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const storage = new S3ModelStorage(s3);

  await storage.publishVersion({
    project: PROJECT,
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
        .filter((key) => key.startsWith(`${ROOT}/apply-data/liquibase/`))
        .map((key) => key.slice(`${ROOT}/apply-data/liquibase/`.length).split('/')[0]),
    )],
    ['changelogs'],
  );
  assert.equal(keys.includes(`${ROOT}/model/latest.json`), false, 'model/latest.json не пишется');
  assert.ok(keys.every((key) => !/\/model\/v?\d+\//.test(key)), 'папок версии у модуля нет');
});

test('Модуль без папки версии: пакеты в model/, reader читает области проекта по манифесту', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const storage = new S3ModelStorage(s3);
  const reader = new S3VersioningReader(s3);

  await storage.publishVersion({
    project: PROJECT,
    history: [changeset('Version20261216000000_create_type_role', '-- тип')],
    files: [
      stored('model/buf.yaml', 'b'),
      stored('model/proto/experience/achievement_case/v1/achievement_case.proto', 'syntax'),
      stored('model/vendor/googleapis/google/type/date.proto', 'дата'),
      stored('kit/changelogs/root-changelog.xml', '<r/>'),
      stored('kit/opensearch/achievement_case.json', '{}'),
    ],
    packaging,
  });

  // Сценарий «Модуль без папки версии»: пакеты проекта — в model/.
  assert.ok(s3.objects.has(`${ROOT}/model/buf.yaml`));
  assert.ok(s3.objects.has(`${ROOT}/model/proto/experience/achievement_case/v1/achievement_case.proto`));

  const modelArea = await reader.readAreaFiles(PROJECT, 'model');
  assert.ok(modelArea !== null);
  assert.deepEqual(
    modelArea.map((file) => file.path).sort(),
    ['model/buf.yaml', 'model/proto/experience/achievement_case/v1/achievement_case.proto', 'model/vendor/googleapis/google/type/date.proto'],
  );

  const kitArea = await reader.readAreaFiles(PROJECT, 'kit');
  assert.ok(kitArea !== null);
  assert.deepEqual(
    kitArea.map((file) => file.path).sort(),
    ['kit/changelogs/objects/types/Version20261216000000_create_type_role.sql', 'kit/changelogs/root-changelog.xml', 'kit/opensearch/achievement_case.json'],
  );

  // Расхождение суммы файла — отказ с именем файла; манифеста нет — null.
  s3.objects.set(`${ROOT}/apply-data/opensearch/v1/achievement_case.json`, new TextEncoder().encode('испорчен'));
  await assert.rejects(() => reader.readAreaFiles(PROJECT, 'kit'), /не сходится с манифестом: experience\/models\/experience\/apply-data\/opensearch\/v1\/achievement_case\.json/);

  const absent = await reader.readManifest('orders');
  assert.equal(absent, null, 'манифеста нет — null');
});

test('Вторая модель проекта: один манифест, пакеты обеих моделей, changeset обеих моделей в одном дереве', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const storage = new S3ModelStorage(s3);

  // Первая модель проекта — achievement-case.
  const firstCs = stored('kit/changelogs/objects/tables/Version20261221000000_create_table_achievement_case.sql', '-- кейс');
  const first = await storage.publishVersion({
    project: PROJECT,
    history: [firstCs],
    files: [
      stored('model/buf.yaml', 'b'),
      stored('model/proto/experience/achievement_case/v1/achievement_case.proto', 'первая'),
      stored('kit/changelogs/root-changelog.xml', '<r1/>'),
      stored('kit/opensearch/achievement_case.json', '{"a":1}'),
    ],
    packaging,
  });

  // Вторая модель проекта — user: дописывает свой changeset в то же дерево,
  // манифест один, пакеты обеих моделей в model/.
  const secondCs = stored('kit/changelogs/objects/tables/Version20261221010000_create_table_user.sql', '-- пользователь');
  const second = await storage.publishVersion({
    project: PROJECT,
    history: [firstCs, secondCs],
    files: [
      stored('model/buf.yaml', 'b'),
      stored('model/proto/experience/achievement_case/v1/achievement_case.proto', 'первая'),
      stored('model/proto/experience/user/v1/user.proto', 'вторая'),
      stored('kit/changelogs/root-changelog.xml', '<r2/>'),
      stored('kit/opensearch/achievement_case.json', '{"a":1}'),
      stored('kit/opensearch/user.json', '{"u":1}'),
    ],
    packaging,
  });

  const manifests = [...s3.objects.keys()].filter((key) => key.startsWith('models/') && key.endsWith('/manifest.json'));
  assert.deepEqual(manifests, [`${ROOT}/manifest.json`], 'манифест в адресе проекта один');
  assert.equal(second.manifest.layout, 5);
  assert.ok(!('model' in second.manifest), 'поля model в манифесте нет');
  assert.notEqual(second.manifestSha256, first.manifestSha256, 'публикация второй модели меняет сумму манифеста');
  assert.ok(s3.objects.has(`${ROOT}/model/proto/experience/achievement_case/v1/achievement_case.proto`), 'пакет первой модели в model/');
  assert.ok(s3.objects.has(`${ROOT}/model/proto/experience/user/v1/user.proto`), 'пакет второй модели в model/');

  // Сценарий «История общая для моделей проекта»: changeset обеих моделей —
  // в models/experience/apply-data/liquibase/changelogs/objects/, корневой
  // changelog в этом дереве один; прежний changeset байт-в-байт прежний.
  assert.equal(new TextDecoder().decode(s3.objects.get(`${ROOT}/apply-data/liquibase/changelogs/objects/tables/Version20261221000000_create_table_achievement_case.sql`) ?? new Uint8Array(0)), '-- кейс', 'прежний changeset байт-в-байт равен');
  assert.equal(new TextDecoder().decode(s3.objects.get(`${ROOT}/apply-data/liquibase/changelogs/objects/tables/Version20261221010000_create_table_user.sql`) ?? new Uint8Array(0)), '-- пользователь', 'changeset второй модели дописан в то же дерево');
  const changelogRoots = [...s3.objects.keys()].filter((key) => key.endsWith('/changelogs/root-changelog.xml'));
  assert.deepEqual(changelogRoots, [`${ROOT}/apply-data/liquibase/changelogs/root-changelog.xml`], 'корневой changelog один');

  // Сценарий «Индексы двух моделей»: в apply-data/opensearch/v1/ лежат
  // achievement_case.json и user.json.
  assert.ok(s3.objects.has(`${ROOT}/apply-data/opensearch/v1/achievement_case.json`), 'Index JSON первой модели в opensearch/v1/');
  assert.ok(s3.objects.has(`${ROOT}/apply-data/opensearch/v1/user.json`), 'Index JSON второй модели в opensearch/v1/');
});

test('Файл модуля исчез: запись model/ прежнего манифеста, которой нет в новой, удалена', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const storage = new S3ModelStorage(s3);

  await storage.publishVersion({
    project: PROJECT,
    history: [],
    files: [
      stored('model/buf.yaml', 'b'),
      stored('model/proto/experience/achievement_case/v1/achievement_case.proto', 'первая'),
      stored('kit/changelogs/root-changelog.xml', '<r/>'),
    ],
    packaging,
  });

  // Сценарий «Файл модуля исчез»: файл модуля удалён из рабочего каталога —
  // публикации его нет, манифест не перечисляет.
  const second = await storage.publishVersion({
    project: PROJECT,
    history: [],
    files: [
      stored('model/buf.yaml', 'b'),
      stored('kit/changelogs/root-changelog.xml', '<r2/>'),
    ],
    packaging,
  });

  assert.equal(s3.objects.has(`${ROOT}/model/proto/experience/achievement_case/v1/achievement_case.proto`), false, 'исчезнувший файл модуля удалён');
  assert.ok(!second.manifest.files.some((entry) => entry.path.endsWith('.proto')), 'манифест его не перечисляет');
});

test('Обновление на месте: корневой changelog и Index JSON перезаписаны, второго файла индекса в v1 нет', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const storage = new S3ModelStorage(s3);

  await storage.publishVersion({
    project: PROJECT,
    history: [changeset('Version20261216000000_create_type_role', '-- тип')],
    files: [stored('model/buf.yaml', 'b'), stored('kit/changelogs/root-changelog.xml', '<r1/>'), stored('kit/opensearch/order.json', '{"v":1}')],
    packaging,
  });
  await storage.publishVersion({
    project: PROJECT,
    history: [changeset('Version20261216000000_create_type_role', '-- тип')],
    files: [stored('model/buf.yaml', 'b'), stored('kit/changelogs/root-changelog.xml', '<r2/>'), stored('kit/opensearch/order.json', '{"v":2}'), stored('kit/opensearch-mapping/order.json', '{"vip":1}')],
    packaging,
  });

  assert.equal(new TextDecoder().decode(s3.objects.get(`${ROOT}/apply-data/liquibase/changelogs/root-changelog.xml`) ?? new Uint8Array(0)), '<r2/>', 'корневой changelog перезаписан');
  assert.equal(new TextDecoder().decode(s3.objects.get(`${ROOT}/apply-data/opensearch/v1/order.json`) ?? new Uint8Array(0)), '{"v":2}', 'Index JSON перезаписан');
  const indexFiles = [...s3.objects.keys()].filter((key) => key.startsWith(`${ROOT}/apply-data/opensearch/v1/`) && !key.includes('/mapping/'));
  assert.deepEqual(indexFiles, [`${ROOT}/apply-data/opensearch/v1/order.json`], 'второго файла индекса в v1/ нет');
  assert.ok(s3.objects.has(`${ROOT}/apply-data/opensearch/v1/mapping/order.json`), 'дополнение mapping записано');
});

test('Новый changeset дописан: ключи истории читаются до первой записи, та же сумма — пропуск', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const storage = new S3ModelStorage(s3);

  const first = changeset('Version20261216000000_create_type_role', '-- тип');
  const second = changeset('Version20261216001000_create_table_customer', '-- таблица');
  await storage.publishVersion({ project: PROJECT, history: [first, second], files: [stored('model/buf.yaml', 'b')], packaging });
  const eventsAfterFirst = s3.events.length;

  // Вторая публикация повторяет первый changeset байт-в-байт и добавляет третий.
  const third = changeset('Version20261216002000_create_table_order', '-- заказ');
  await storage.publishVersion({ project: PROJECT, history: [first, third], files: [stored('model/buf.yaml', 'v2')], packaging });

  const round = s3.events.slice(eventsAfterFirst);
  const firstWrite = round.findIndex((line) => line.startsWith('put '));
  assert.ok(firstWrite > 0, 'вторая публикация что-то записала');
  for (const line of round.filter((item) => item.startsWith(`get ${ROOT}/apply-data/liquibase/changelogs/objects/`))) {
    assert.ok(round.indexOf(line) < firstWrite, `ключ истории читается до первой записи: ${line}`);
  }
  assert.equal(
    round.includes(`put ${ROOT}/apply-data/liquibase/changelogs/objects/types/Version20261216000000_create_type_role.sql`),
    false,
    'файл с той же суммой не перезаписан',
  );
  assert.equal(s3.puts.filter((key) => key === `${ROOT}/apply-data/liquibase/changelogs/objects/types/Version20261216001000_create_table_customer.sql`).length, 1, 'первый changeset записан один раз');
  assert.equal(new TextDecoder().decode(s3.objects.get(`${ROOT}/apply-data/liquibase/changelogs/objects/types/Version20261216002000_create_table_order.sql`) ?? new Uint8Array(0)), '-- заказ', 'новый changeset дописан');
});

test('Конфликт в истории — отказ до всякой записи', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const storage = new S3ModelStorage(s3);

  const conflict = changeset('Version20261216000000_create_type_role', '-- тип');
  await storage.publishVersion({ project: PROJECT, history: [conflict], files: [stored('model/buf.yaml', 'b')], packaging });
  const keysBefore = [...s3.objects.keys()].sort();
  const eventsBefore = s3.events.length;

  await assert.rejects(
    () =>
      storage.publishVersion({
        project: PROJECT,
        history: [{ path: conflict.path, bytes: new TextEncoder().encode('-- другой тип') }],
        files: [stored('model/buf.yaml', 'v2')],
        packaging,
      }),
    /в истории наката есть файл с тем же именем, но иной суммой: kit\/changelogs\/objects\/types\/Version20261216000000_create_type_role\.sql/,
  );

  assert.deepEqual(s3.events.slice(eventsBefore).filter((line) => line.startsWith('put ')), [], 'записей нет');
  assert.deepEqual([...s3.objects.keys()].sort(), keysBefore, 'в S3 ничего не изменилось, манифест прежний');
});

test('Прежние объекты не тронуты: публикация раскладки 5 не трогает объекты раскладки 4 под адресом модели', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const storage = new S3ModelStorage(s3);

  // Объекты прежних публикаций раскладки 4 — адрес модели
  // models/<проект>/<модель>/: манифест, дерево и модуль под ней.
  const former = new Map<string, Uint8Array>([
    ['models/experience/achievement-case/manifest.json', new TextEncoder().encode('{"layout":4}')],
    ['models/experience/achievement-case/apply-data/liquibase/changelogs/root-changelog.xml', new TextEncoder().encode('<r1/>')],
    ['models/experience/achievement-case/apply-data/liquibase/changelogs/objects/types/old.sql', new TextEncoder().encode('-- старое')],
    ['models/experience/achievement-case/model/buf.yaml', new TextEncoder().encode('прежний')],
  ]);
  for (const [key, bytes] of former) {
    s3.objects.set(key, bytes);
  }

  await storage.publishVersion({
    project: PROJECT,
    history: [changeset('Version20261216000000_create_type_role', '-- тип')],
    files: [stored('model/buf.yaml', 'новый'), stored('kit/changelogs/root-changelog.xml', '<r/>')],
    packaging,
  });

  for (const [key, bytes] of former) {
    assert.deepEqual(s3.objects.get(key), bytes, `прежний объект не тронут: ${key}`);
  }
});

test('манифест раскладки 4 в корне адреса проекта — отказ', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const reader = new S3VersioningReader(s3);

  const manifest = {
    project: PROJECT,
    model: 'achievement-case',
    version: 2,
    layout: 4,
    files: [],
  };
  s3.objects.set(`${ROOT}/manifest.json`, new TextEncoder().encode(JSON.stringify(manifest)));

  await assert.rejects(
    () => reader.readManifest(PROJECT),
    /называет неподерживаемую раскладку 4 .* обновите Рабочий процесс/,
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

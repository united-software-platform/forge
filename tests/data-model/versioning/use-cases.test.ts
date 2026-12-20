// Задача 2.2 изменения apply-data-per-project: сценарии open, save, clean
// и import на заглушках портов — вид определяется по манифесту проекта:
// открытие второй модели опубликованного проекта даёт вид «изменённое»,
// сумму базового манифеста и пакеты первой модели; комплект проекта —
// в base/kit/; импорт без модели публикует каталог со всеми пакетами
// и отказывает при манифесте в корне адреса проекта или файлах модуля
// вне пространства имён проекта.

const PROJECT = 'experience';

import { createHash } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { OpenChangeUseCase } from '../../../src/data-model/versioning/application/open-change.ts';
import { SaveDraftUseCase } from '../../../src/data-model/versioning/application/save-draft.ts';
import { CleanWorkingCopyUseCase } from '../../../src/data-model/versioning/application/clean-working-copy.ts';
import { ImportModelUseCase } from '../../../src/data-model/versioning/application/import-model.ts';
import { PublishVersionUseCase } from '../../../src/data-model/versioning/application/publish-version.ts';
import { SetupUseCase } from '../../../src/data-model/versioning/application/setup.ts';
import type {
  BucketSetup,
  ChangeIdGenerator,
  KitDataExport,
  PackagingReader,
  PackagingSource,
  PackagingWriter,
  VersioningReader,
  WorkingCopyRecord,
  WorkingCopies,
  WorkingFilesSource,
} from '../../../src/data-model/versioning/application/contracts.ts';
import { EnvironmentError } from '../../../src/data-model/shared/index.ts';
import type { AssembleKitDataOutput, KitPackaging, KitPackagingDescription } from '../../../src/data-model/apply/index.ts';
import type { DraftSnapshot, ModelStorage, PublishedVersion, StoredFile, VersionSnapshot } from '../../../src/data-model/versioning/domain/versioning.ts';

class MemoryChangeIds implements ChangeIdGenerator {
  private counter = 0;

  next(): string {
    this.counter += 1;
    return `c-${this.counter}`;
  }
}

class MemoryWorkingCopies implements WorkingCopies {
  readonly records = new Map<string, WorkingCopyRecord>();
  readonly written: { workDir: string; files: readonly StoredFile[] }[] = [];
  readonly removed: string[] = [];

  async create(input: { project: string; model?: string; changeId: string; baseManifestSha256?: string }): Promise<{ workDir: string }> {
    const workDir = `.tmp/model-work/${input.changeId}`;
    const record: WorkingCopyRecord = {
      project: input.project,
      ...(input.model === undefined ? {} : { model: input.model }),
      changeId: input.changeId,
      ...(input.baseManifestSha256 === undefined ? {} : { baseManifestSha256: input.baseManifestSha256 }),
    };
    this.records.set(workDir, record);
    return { workDir };
  }

  async record(workDir: string): Promise<WorkingCopyRecord | null> {
    return this.records.get(workDir) ?? null;
  }

  async markPublished(workDir: string, manifestSha256: string): Promise<void> {
    const record = this.records.get(workDir);
    if (record !== undefined) {
      this.records.set(workDir, { ...record, publishedManifestSha256: manifestSha256 });
    }
  }

  async writeFiles(workDir: string, files: readonly StoredFile[]): Promise<void> {
    this.written.push({ workDir, files });
  }

  async remove(workDir: string): Promise<void> {
    this.removed.push(workDir);
    this.records.delete(workDir);
  }
}

class MemoryReader implements VersioningReader {
  manifest: PublishedVersion | null = null;
  areaFiles = new Map<string, readonly StoredFile[]>();

  async readManifest(project: string): Promise<PublishedVersion | null> {
    return this.manifest === null ? null : { manifest: this.manifest.manifest, manifestSha256: this.manifest.manifestSha256 };
  }

  async readAreaFiles(project: string, area: 'model' | 'kit'): Promise<readonly StoredFile[] | null> {
    return this.areaFiles.get(area) ?? null;
  }
}

class MemoryFilesSource implements WorkingFilesSource {
  moduleFiles: readonly StoredFile[] = [];
  applyData: readonly StoredFile[] = [];

  async moduleModelFiles(): Promise<readonly StoredFile[]> {
    return this.moduleFiles;
  }

  async applyDataFiles(): Promise<readonly StoredFile[]> {
    return this.applyData;
  }
}

class MemoryStorage implements ModelStorage {
  drafts: DraftSnapshot[] = [];
  versions: VersionSnapshot[] = [];

  async recordDraft(snapshot: DraftSnapshot): Promise<void> {
    this.drafts.push(snapshot);
  }

  async publishVersion(snapshot: VersionSnapshot): Promise<PublishedVersion> {
    this.versions.push(snapshot);
    return { manifest: { project: snapshot.project, version: 'v1', layout: 5, files: [] }, manifestSha256: 'm'.repeat(64) };
  }
}

const KIT_DATA_OUTPUT: AssembleKitDataOutput = {
  status: 'assembled',
  files: [{ path: 'changelogs/root-changelog.xml', bytes: new TextEncoder().encode('<r/>') }],
};

const PACKAGING: { readonly sha256: string; readonly description: KitPackagingDescription } = {
  sha256: 'b'.repeat(64),
  description: { files: [{ path: 'README.md', sha256: '1'.repeat(64), size: 1 }], applyCommands: [], consumerParameters: [] },
};

function setup() {
  const reader = new MemoryReader();
  const workingCopies = new MemoryWorkingCopies();
  const changeIds = new MemoryChangeIds();
  const storage = new MemoryStorage();
  const filesSource = new MemoryFilesSource();
  const kitDataExport: KitDataExport = { execute: async () => KIT_DATA_OUTPUT };
  const packaging: PackagingReader = { readCurrent: async () => PACKAGING };
  const publish = new PublishVersionUseCase({ storage, reader, workingCopies, filesSource, kitDataExport: () => kitDataExport, packaging, sha256: (bytes) => createHash('sha256').update(bytes).digest('hex') });
  return {
    reader,
    workingCopies,
    changeIds,
    storage,
    filesSource,
    open: new OpenChangeUseCase({ reader, workingCopies, changeIds }),
    save: new SaveDraftUseCase({ storage, workingCopies, filesSource }),
    clean: new CleanWorkingCopyUseCase({ workingCopies }),
    importModel: new ImportModelUseCase({ reader, workingCopies, filesSource, changeIds, publish }),
  };
}

test('открытие новой модели: пустой рабочий каталог, вид — новое', async () => {
  const { open } = setup();
  const output = await open.execute({ project: PROJECT, model: 'kwork' });
  assert.deepEqual(output, {
    status: 'opened',
    workDir: '.tmp/model-work/c-1',
    changeId: 'c-1',
    project: PROJECT,
    model: 'kwork',
    kind: 'new',
  });
});

test('Изменённая модель: вид и baseManifestSha256 из манифеста проекта, модуль — в корень каталога', async () => {
  const { reader, open, workingCopies } = setup();
  reader.manifest = { manifest: { project: PROJECT, version: 'v1', layout: 5, files: [] }, manifestSha256: 'a'.repeat(64) };
  reader.areaFiles.set(
    'model',
    [
      { path: 'model/buf.yaml', bytes: new TextEncoder().encode('b') },
      { path: 'model/proto/experience/kwork/v1/kwork.proto', bytes: new TextEncoder().encode('p') },
    ],
  );
  reader.areaFiles.set('kit', [
    { path: 'kit/changelogs/root-changelog.xml', bytes: new TextEncoder().encode('<root/>') },
    { path: 'kit/changelogs/objects/types/Version20261210000000_create_type_role.sql', bytes: new TextEncoder().encode('-- sql') },
    { path: 'kit/opensearch/order.json', bytes: new TextEncoder().encode('{}') },
  ]);

  const output = await open.execute({ project: PROJECT, model: 'kwork' });
  assert.deepEqual(output, {
    status: 'opened',
    workDir: '.tmp/model-work/c-1',
    changeId: 'c-1',
    project: PROJECT,
    model: 'kwork',
    kind: 'changed',
    baseManifestSha256: 'a'.repeat(64),
    baseKitDir: '.tmp/model-work/c-1/base/kit',
  });
  assert.deepEqual(
    workingCopies.written[0].files.map((file) => file.path),
    ['buf.yaml', 'proto/experience/kwork/v1/kwork.proto'],
    'модуль модели — в корень рабочего каталога, файл модели — по адресу пространства имён',
  );
});

test('Новая модель в опубликованном проекте: вид «изменённое», пакеты первой модели без файла второй, base/kit/ с changeset первой', async () => {
  const { reader, open, workingCopies } = setup();
  reader.manifest = { manifest: { project: PROJECT, version: 'v1', layout: 5, files: [] }, manifestSha256: 'a'.repeat(64) };
  // Модуль проекта содержит пакет первой модели — achievement-case;
  // пакета второй модели — user — в нём нет.
  reader.areaFiles.set('model', [
    { path: 'model/buf.yaml', bytes: new TextEncoder().encode('b') },
    { path: 'model/proto/experience/achievement_case/v1/achievement_case.proto', bytes: new TextEncoder().encode('первая') },
    { path: 'model/vendor/googleapis/google/type/date.proto', bytes: new TextEncoder().encode('дата') },
  ]);
  reader.areaFiles.set('kit', [
    { path: 'kit/changelogs/root-changelog.xml', bytes: new TextEncoder().encode('<root/>') },
    { path: 'kit/changelogs/objects/types/Version20261221000000_create_table_achievement_case.sql', bytes: new TextEncoder().encode('-- кейс') },
    { path: 'kit/opensearch/achievement_case.json', bytes: new TextEncoder().encode('{}') },
  ]);

  const output = await open.execute({ project: PROJECT, model: 'user' });
  assert.ok(output.status === 'opened');
  if (output.status !== 'opened') return;
  assert.equal(output.model, 'user', 'модель записи — открываемая модель');
  assert.equal(output.kind, 'changed', 'вид определяется по проекту, не по модели');
  assert.equal(output.baseManifestSha256, 'a'.repeat(64), 'сумма манифеста базовой Версии модели проекта');
  assert.deepEqual(
    workingCopies.written[0].files.map((file) => file.path),
    ['buf.yaml', 'proto/experience/achievement_case/v1/achievement_case.proto', 'vendor/googleapis/google/type/date.proto'],
    'пакеты первой модели — в корень рабочего каталога, файла второй модели нет',
  );
  assert.deepEqual(
    workingCopies.written[1].files.map((file) => file.path),
    [
      'base/kit/changelogs/root-changelog.xml',
      'base/kit/changelogs/objects/types/Version20261221000000_create_table_achievement_case.sql',
      'base/kit/opensearch/achievement_case.json',
    ],
    'base/kit/ — комплект проекта с changeset первой модели',
  );
});

test('Комплект собран по правилу раскладки: changeset из дерева Liquibase, состояние из opensearch/v1/, без упаковки', async () => {
  const { reader, open, workingCopies } = setup();
  reader.manifest = { manifest: { project: PROJECT, version: 'v1', layout: 5, files: [] }, manifestSha256: 'a'.repeat(64) };
  reader.areaFiles.set('model', [
    { path: 'model/buf.yaml', bytes: new TextEncoder().encode('b') },
    { path: 'model/proto/experience/kwork/v1/kwork.proto', bytes: new TextEncoder().encode('p') },
  ]);
  // Заглушка порта чтения возвращает файлы по правилу раскладки:
  // changeset приходят из дерева Liquibase, корневой changelog, Index JSON
  // и дополнения mapping — из opensearch/v1/; записи упаковки читатель
  // области не отдаёт.
  reader.areaFiles.set('kit', [
    { path: 'kit/changelogs/root-changelog.xml', bytes: new TextEncoder().encode('<root/>') },
    { path: 'kit/changelogs/objects/types/Version20261210000000_create_type_role.sql', bytes: new TextEncoder().encode('-- sql') },
    { path: 'kit/opensearch/order.json', bytes: new TextEncoder().encode('{}') },
    { path: 'kit/opensearch-mapping/order.json', bytes: new TextEncoder().encode('{"дополнение":1}') },
  ]);

  const output = await open.execute({ project: PROJECT, model: 'kwork' });
  assert.ok(output.status === 'opened');
  if (output.status !== 'opened') return;
  assert.equal(output.kind, 'changed');
  assert.equal(output.baseManifestSha256, 'a'.repeat(64));
  assert.deepEqual(
    workingCopies.written[1].files.map((file) => file.path),
    [
      'base/kit/changelogs/root-changelog.xml',
      'base/kit/changelogs/objects/types/Version20261210000000_create_type_role.sql',
      'base/kit/opensearch/order.json',
      'base/kit/opensearch-mapping/order.json',
    ],
    'в base/kit/ — changeset дерева Liquibase, корневой changelog и индексы; без драйвера, инструкции, сценария и манифеста комплекта',
  );
});

test('Прежние раскладки не читаются и не переносятся: проект без манифеста в корне адреса открывается как новый', async () => {
  const { open, workingCopies } = setup();
  // Манифеста в корне адреса проекта нет — даже если в бакете лежат объекты
  // прежних раскладок под адресом модели (models/<проект>/<модель>/):
  // код их не читает, прежняя область не изменяется.
  const output = await open.execute({ project: PROJECT, model: 'achievement-case' });
  assert.deepEqual(output, {
    status: 'opened',
    workDir: '.tmp/model-work/c-1',
    changeId: 'c-1',
    project: PROJECT,
    model: 'achievement-case',
    kind: 'new',
  });
  assert.deepEqual(workingCopies.written, [], 'ничего не скачано');
});

test('Модуль вне пространства имён проекта — импорт отказывает с именем файла и пространством имён', async () => {
  const { importModel, filesSource, storage } = setup();
  filesSource.moduleFiles = [
    { path: 'buf.yaml', bytes: new Uint8Array(1) },
    { path: 'proto/other/order/v1/order.proto', bytes: new Uint8Array(2) },
  ];

  const output = await importModel.execute({ project: PROJECT, from: 'models/kwork' });
  assert.equal(output.status, 'refused');
  if (output.status === 'refused') {
    assert.match(output.reason, /файл модуля вне пространства имён проекта proto\/experience\/: proto\/other\/order\/v1\/order\.proto/);
  }
  assert.deepEqual(storage.versions, [], 'в S3 записи нет');
});

test('Импорт публикует первую Версию модели проекта со всеми пакетами каталога', async () => {
  const { importModel, filesSource, storage, workingCopies } = setup();
  filesSource.moduleFiles = [
    { path: 'buf.yaml', bytes: new Uint8Array(1) },
    { path: 'proto/experience/achievement_case/v1/achievement_case.proto', bytes: new Uint8Array(2) },
    { path: 'proto/experience/user/v1/user.proto', bytes: new Uint8Array(3) },
  ];

  const output = await importModel.execute({ project: PROJECT, from: 'models/kwork' });
  assert.equal(output.status, 'published');
  if (output.status === 'published') {
    assert.equal(output.version, 'v1');
    assert.deepEqual(Object.keys(output.reference).sort(), ['project', 'sha256', 'version']);
  }
  assert.equal(storage.versions.length, 1, 'опубликована одна Версия модели');
  assert.deepEqual(
    storage.versions[0].files.filter((file) => file.path.startsWith('model/proto/')).map((file) => file.path),
    ['model/proto/experience/achievement_case/v1/achievement_case.proto', 'model/proto/experience/user/v1/user.proto'],
    'оба пакета каталога опубликованы',
  );
  assert.deepEqual(workingCopies.removed, ['.tmp/model-work/import-c-1'], 'временный рабочий каталог удалён');
});

test('Проект уже в S3 — импорт отказывает при манифесте в корне адреса', async () => {
  const { importModel, reader, filesSource } = setup();
  reader.manifest = { manifest: { project: PROJECT, version: 'v1', layout: 5, files: [] }, manifestSha256: 'a'.repeat(64) };
  filesSource.moduleFiles = [
    { path: 'buf.yaml', bytes: new Uint8Array(1) },
    { path: 'proto/experience/kwork/v1/kwork.proto', bytes: new Uint8Array(2) },
  ];

  const output = await importModel.execute({ project: PROJECT, from: 'models/kwork' });
  assert.deepEqual(output, { status: 'refused', reason: `у проекта ${PROJECT} уже есть манифест в корне адреса — Версия модели опубликована` });
});

test('базовая версия неполна — отказ', async () => {
  const { reader, open } = setup();
  reader.manifest = { manifest: { project: PROJECT, version: 'v1', layout: 5, files: [] }, manifestSha256: 'a'.repeat(64) };
  const output = await open.execute({ project: PROJECT, model: 'kwork' });
  assert.equal(output.status, 'refused');
  if (output.status === 'refused') {
    assert.match(output.reason, /базовая Версия модели не читается: манифеста в корне адреса/);
  }
});

test('каждое открытие — свой идентификатор и каталог', async () => {
  const { open } = setup();
  const first = await open.execute({ project: PROJECT, model: 'kwork' });
  const second = await open.execute({ project: PROJECT, model: 'kwork' });
  assert.ok(first.status === 'opened' && second.status === 'opened');
  if (first.status === 'opened' && second.status === 'opened') {
    assert.notEqual(first.changeId, second.changeId);
    assert.notEqual(first.workDir, second.workDir);
  }
});

test('сохранение: модуль — в model/, Данные наката — в apply-data/', async () => {
  const { open, save, storage, filesSource } = setup();
  const opened = await open.execute({ project: PROJECT, model: 'kwork' });
  assert.ok(opened.status === 'opened');

  filesSource.moduleFiles = [{ path: 'buf.yaml', bytes: new Uint8Array(1) }, { path: 'proto/k/model.proto', bytes: new Uint8Array(2) }];
  filesSource.applyData = [{ path: 'apply-data/opensearch/customer.json', bytes: new Uint8Array(3) }];

  const output = await save.execute({ workDir: opened.workDir });
  assert.deepEqual(output, { status: 'saved', project: PROJECT, model: 'kwork', changeId: 'c-1', files: 3 });
  assert.deepEqual(
    storage.drafts[0].files.map((file) => file.path),
    ['model/buf.yaml', 'model/proto/k/model.proto', 'apply-data/opensearch/customer.json'],
  );
});

test('сохранение каталога без записи — отказ, к хранилищу обращения нет', async () => {
  const { save, storage } = setup();
  const output = await save.execute({ workDir: '.tmp/model-work/чужой' });
  assert.equal(output.status, 'refused');
  assert.deepEqual(storage.drafts, []);
});

test('очистка удаляет рабочий каталог; повторная — отказ', async () => {
  const { open, clean, workingCopies } = setup();
  const opened = await open.execute({ project: PROJECT, model: 'kwork' });
  assert.ok(opened.status === 'opened');

  const cleaned = await clean.execute({ workDir: opened.workDir });
  assert.deepEqual(cleaned, { status: 'cleaned', workDir: opened.workDir });
  assert.deepEqual(workingCopies.removed, [opened.workDir]);

  const second = await clean.execute({ workDir: opened.workDir });
  assert.equal(second.status, 'refused');
});

// Задача 6.1 изменения s3-layout-3: подготовка бакета — создать, поставить
// правило lifecycle черновиков и записать упаковку текущего forge.

class MemoryBucketSetup implements BucketSetup {
  exists = false;
  lifecycle: string | null = null;

  async ensure(): Promise<'created' | 'exists'> {
    return this.exists ? 'exists' : ((this.exists = true), 'created');
  }

  async ensureLifecycle(): Promise<'set' | 'already'> {
    if (this.lifecycle !== null && this.lifecycle.includes('expire-drafts')) {
      return 'already';
    }
    this.lifecycle = '<LifecycleConfiguration><Rule><ID>expire-drafts</ID></Rule></LifecycleConfiguration>';
    return 'set';
  }
}

class MemoryPackagingWriter implements PackagingWriter {
  readonly written: KitPackaging[] = [];

  async write(packaging: KitPackaging): Promise<void> {
    this.written.push(packaging);
  }
}

function packagingOf(sha256: string): KitPackaging {
  return { files: [{ path: 'kit.json', bytes: new TextEncoder().encode(`{"files":[]}\n`) }], sha256 };
}

test('setup: бакета нет — создаёт, ставит правило lifecycle, записывает упаковку', async () => {
  const bucketSetup = new MemoryBucketSetup();
  const writer = new MemoryPackagingWriter();
  const source: PackagingSource = { read: async () => packagingOf('a'.repeat(64)) };
  const setupUseCase = new SetupUseCase({ bucketSetup, packaging: source, packagingWriter: writer });

  assert.deepEqual(await setupUseCase.execute(), { status: 'created' });
  assert.equal(bucketSetup.lifecycle?.includes('expire-drafts'), true, 'правило lifecycle поставлено');
  assert.equal(writer.written.length, 1, 'упаковка записана');
});

test('setup: бакет есть — не пересоздаёт, правило и упаковку приводит в порядок', async () => {
  const bucketSetup = new MemoryBucketSetup();
  bucketSetup.exists = true;
  const writer = new MemoryPackagingWriter();
  const source: PackagingSource = { read: async () => packagingOf('a'.repeat(64)) };
  const setupUseCase = new SetupUseCase({ bucketSetup, packaging: source, packagingWriter: writer });

  assert.deepEqual(await setupUseCase.execute(), { status: 'exists' });
  assert.equal(bucketSetup.lifecycle?.includes('expire-drafts'), true, 'правило lifecycle поставлено и у существующего бакета');
  assert.equal(writer.written.length, 1);

  const again = await setupUseCase.execute();
  assert.deepEqual(again, { status: 'exists' }, 'повторный запуск не меняет статус');
  assert.equal(writer.written.length, 2, 'current.json переписан идемпотентно');
});

test('setup: упаковка изменилась — записана новая сумма, прежняя не тронута', async () => {
  const bucketSetup = new MemoryBucketSetup();
  bucketSetup.exists = true;
  const writer = new MemoryPackagingWriter();
  let sha = 'a'.repeat(64);
  const source: PackagingSource = { read: async () => packagingOf(sha) };
  const setupUseCase = new SetupUseCase({ bucketSetup, packaging: source, packagingWriter: writer });

  await setupUseCase.execute();
  sha = 'b'.repeat(64);
  await setupUseCase.execute();
  assert.deepEqual(
    writer.written.map((packaging) => packaging.sha256),
    ['a'.repeat(64), 'b'.repeat(64)],
    'каждая сумма записана',
  );
});

test('setup: пакеты драйвера не подготовлены — ошибка окружения с командой подготовки', async () => {
  const bucketSetup = new MemoryBucketSetup();
  const writer = new MemoryPackagingWriter();
  const source: PackagingSource = {
    read: async () => {
      throw new EnvironmentError('пакеты драйвера не подготовлены: liquibase_libs/ не найден; подготовка — mise run model-apply-data-setup');
    },
  };
  const setupUseCase = new SetupUseCase({ bucketSetup, packaging: source, packagingWriter: writer });

  await assert.rejects(() => setupUseCase.execute(), (error: unknown) => {
    assert.ok(error instanceof EnvironmentError);
    assert.match(error.message, /пакеты драйвера не подготовлены.*model-apply-data-setup/s);
    return true;
  });
  assert.deepEqual(writer.written, [], 'упаковка не записана');
});

// Задача 2.3 изменения apply-data-per-project: публикация и импорт —
// полный материал, предохранитель по суммам манифеста проекта, идемпотентная
// повторная публикация, отказы кодом 1 (нет модуля модели, неполные Данные
// наката, проект уже в S3, пакет вне пространства имён проекта), манифест
// комплекта не строится. Вторая модель проекта публикуется как изменённое
// Изменение: комплект собирается с базовым комплектом проекта. Версия
// модели — сумма манифеста, номеров по порядку нет: результат — version
// «v1» и ссылка без модели.

import { createHash } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { PublishVersionUseCase } from '../../../src/data-model/versioning/application/publish-version.ts';
import { ImportModelUseCase } from '../../../src/data-model/versioning/application/import-model.ts';
import { EnvironmentError } from '../../../src/data-model/shared/index.ts';
import type {
  ChangeIdGenerator,
  KitDataExport,
  PackagingReader,
  VersioningReader,
  WorkingCopyRecord,
  WorkingCopies,
  WorkingFilesSource,
} from '../../../src/data-model/versioning/application/contracts.ts';
import type { AssembleKitDataOutput, KitFile, KitPackagingDescription } from '../../../src/data-model/apply/index.ts';
import type {
  DraftSnapshot,
  ModelStorage,
  PublishedVersion,
  Reference,
  StoredFile,
  VersionSnapshot,
} from '../../../src/data-model/versioning/domain/versioning.ts';

const PROJECT = 'experience';
const PACKAGING_SHA = 'b'.repeat(64);
const PUBLISHED_SHA = 'm'.repeat(64);

const KIT_DATA: readonly KitFile[] = [
  { path: 'changelogs/root-changelog.xml', bytes: new TextEncoder().encode('<r/>') },
  { path: 'changelogs/objects/types/Version20261216000000_create_type_role.sql', bytes: new TextEncoder().encode('-- тип') },
  { path: 'opensearch/order.json', bytes: new TextEncoder().encode('{}') },
];

const PACKAGING_DESCRIPTION: KitPackagingDescription = {
  files: [
    { path: 'README.md', sha256: '1'.repeat(64), size: 10 },
    { path: 'apply.sh', sha256: '2'.repeat(64), size: 20 },
    { path: 'liquibase_libs/postgresql-42.7.14.jar', sha256: '3'.repeat(64), size: 30 },
  ],
  applyCommands: [{ target: 'postgresql', command: 'liquibase update' }],
  consumerParameters: [{ name: 'KIT_PG_HOST', description: 'хост PostgreSQL', required: true }],
};

class MemoryWorkingCopies implements WorkingCopies {
  readonly records = new Map<string, WorkingCopyRecord>();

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

  async writeFiles(): Promise<void> {}

  async remove(workDir: string): Promise<void> {
    this.records.delete(workDir);
  }
}

class MemoryReader implements VersioningReader {
  manifest: PublishedVersion | null = null;

  async readManifest(): Promise<PublishedVersion | null> {
    return this.manifest;
  }

  async readAreaFiles(): Promise<readonly StoredFile[] | null> {
    return null;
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

class MemoryKitDataExport implements KitDataExport {
  output: AssembleKitDataOutput = { status: 'assembled', files: [...KIT_DATA] };
  readonly calls: { readonly expectsBaseKit?: boolean }[] = [];

  async execute(input: { readonly expectsBaseKit?: boolean }): Promise<AssembleKitDataOutput> {
    this.calls.push({ ...(input.expectsBaseKit === undefined ? {} : { expectsBaseKit: input.expectsBaseKit }) });
    return this.output;
  }
}

class MemoryPackaging implements PackagingReader {
  current: { readonly sha256: string; readonly description: KitPackagingDescription } | Error | null = {
    sha256: PACKAGING_SHA,
    description: PACKAGING_DESCRIPTION,
  };

  async readCurrent(): Promise<{ readonly sha256: string; readonly description: KitPackagingDescription } | null> {
    if (this.current === null) {
      return null;
    }
    if (this.current instanceof Error) {
      throw this.current;
    }
    return this.current;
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
    return {
      manifest: { project: snapshot.project, version: 'v1', layout: 5, files: [] },
      manifestSha256: PUBLISHED_SHA,
    };
  }
}

class SeqChangeIds implements ChangeIdGenerator {
  private counter = 0;

  next(): string {
    this.counter += 1;
    return `i-${this.counter}`;
  }
}

function setup() {
  const reader = new MemoryReader();
  const workingCopies = new MemoryWorkingCopies();
  const filesSource = new MemoryFilesSource();
  const storage = new MemoryStorage();
  const kitDataExport = new MemoryKitDataExport();
  const packaging = new MemoryPackaging();
  const publish = new PublishVersionUseCase({ storage, reader, workingCopies, filesSource, kitDataExport: () => kitDataExport, packaging, sha256: (bytes) => createHash('sha256').update(bytes).digest('hex') });
  const changeIds = new SeqChangeIds();
  const importModel = new ImportModelUseCase({ reader, workingCopies, filesSource, changeIds, publish });
  return { reader, workingCopies, filesSource, storage, kitDataExport, packaging, publish, importModel };
}

function moduleModel(): readonly StoredFile[] {
  return [
    { path: 'buf.yaml', bytes: new Uint8Array(1) },
    { path: 'proto/experience/kwork/v1/kwork.proto', bytes: new Uint8Array(2) },
  ];
}

function manifestOf(sha256: string): PublishedVersion {
  return { manifest: { project: PROJECT, version: 'v1', layout: 5, files: [] }, manifestSha256: sha256 };
}

test('Публикация создаёт новую Версию модели: данные в дерево, модуль в model/, манифест комплекта не строится', async () => {
  const { publish, storage, filesSource, workingCopies } = setup();
  const { workDir } = await workingCopies.create({ project: PROJECT, model: 'kwork', changeId: 'c-1' });
  filesSource.moduleFiles = moduleModel();

  const output = await publish.execute({ workDir });
  assert.deepEqual(output, {
    status: 'published',
    project: PROJECT,
    model: 'kwork',
    version: 'v1',
    reference: { project: PROJECT, version: 'v1', sha256: PUBLISHED_SHA },
  });
  const snapshot = storage.versions[0];
  assert.deepEqual(
    snapshot.files.map((file) => file.path),
    [
      'model/buf.yaml',
      'model/proto/experience/kwork/v1/kwork.proto',
      'kit/changelogs/root-changelog.xml',
      'kit/opensearch/order.json',
    ],
  );
  assert.deepEqual(
    snapshot.history.map((file) => file.path),
    ['kit/changelogs/objects/types/Version20261216000000_create_type_role.sql'],
    'changeset данных — в дереве Liquibase, в файлах Версии модели их нет',
  );
  assert.equal(
    snapshot.files.some((file) => file.path === 'kit/manifest.json'),
    false,
    'манифест комплекта не строится — его собирает мост при доставке',
  );

  // Упаковка — записи без байтов: файлы упаковки публикация не пишет.
  assert.deepEqual(
    snapshot.packaging.entries.map((entry) => entry.path),
    ['kit/README.md', 'kit/apply.sh', 'kit/liquibase_libs/postgresql-42.7.14.jar'],
  );
  assert.equal(snapshot.packaging.sha256, PACKAGING_SHA);
});

test('Повторная публикация не создаёт новую версию: прежняя ссылка при той же сумме манифеста', async () => {
  const { publish, reader, workingCopies, filesSource, storage } = setup();
  filesSource.moduleFiles = moduleModel();
  const { workDir } = await workingCopies.create({ project: PROJECT, model: 'kwork', changeId: 'c-3' });

  const first = await publish.execute({ workDir });
  reader.manifest = manifestOf(PUBLISHED_SHA);
  const second = await publish.execute({ workDir });
  assert.deepEqual(first, second);
  assert.equal(storage.versions.length, 1, 'новой версии не создано');

  // Сумма манифеста в S3 изменилась — повторная публикация отказывает.
  reader.manifest = manifestOf('x'.repeat(64));
  const third = await publish.execute({ workDir });
  assert.equal(third.status, 'refused');
});

test('Нет модуля модели — отказ, в S3 записи нет', async () => {
  const { publish, workingCopies, storage } = setup();
  const { workDir } = await workingCopies.create({ project: PROJECT, model: 'kwork', changeId: 'c-4' });

  const output = await publish.execute({ workDir });
  assert.equal(output.status, 'refused');
  if (output.status === 'refused') {
    assert.match(output.reason, /модуль модели неполон — нет buf\.yaml/);
  }
  assert.deepEqual(storage.versions, []);
});

test('Файл модели вне пространства имён — отказ с ожидаемым путём файла модели', async () => {
  const { publish, filesSource, storage, workingCopies } = setup();
  filesSource.moduleFiles = [
    { path: 'buf.yaml', bytes: new Uint8Array(1) },
    { path: 'proto/experience/kwork/v1/model.proto', bytes: new Uint8Array(2) },
  ];
  const { workDir } = await workingCopies.create({ project: PROJECT, model: 'kwork', changeId: 'c-5' });

  const output = await publish.execute({ workDir });
  assert.ok(output.status === 'refused');
  if (output.status === 'refused') {
    assert.match(output.reason, /нет файла модели proto\/experience\/kwork\/v1\/kwork\.proto/);
  }
  assert.deepEqual(storage.versions, []);
});

test('Пакет вне пространства имён проекта — отказ с именем файла', async () => {
  const { publish, filesSource, storage, workingCopies } = setup();
  filesSource.moduleFiles = [
    { path: 'buf.yaml', bytes: new Uint8Array(1) },
    { path: 'proto/experience/kwork/v1/kwork.proto', bytes: new Uint8Array(2) },
    { path: 'proto/other/order/v1/order.proto', bytes: new Uint8Array(3) },
  ];
  const { workDir } = await workingCopies.create({ project: PROJECT, model: 'kwork', changeId: 'c-10' });

  const output = await publish.execute({ workDir });
  assert.ok(output.status === 'refused');
  if (output.status === 'refused') {
    assert.match(output.reason, /файл модуля вне пространства имён проекта proto\/experience\/: proto\/other\/order\/v1\/order\.proto/);
  }
  assert.deepEqual(storage.versions, [], 'в S3 нет новой Версии модели');
});

test('Данные наката неполны — отказ с именем отсутствующего', async () => {
  const { publish, kitDataExport, filesSource, workingCopies } = setup();
  filesSource.moduleFiles = moduleModel();
  kitDataExport.output = { status: 'incomplete', missing: 'changelogs/root-changelog.xml' };
  const { workDir } = await workingCopies.create({ project: PROJECT, model: 'kwork', changeId: 'c-6' });

  const output = await publish.execute({ workDir });
  assert.deepEqual(output, { status: 'refused', reason: 'Данные наката неполны: нет changelogs/root-changelog.xml' });
});

test('Упаковка не подготовлена — ошибка с подсказкой подготовки', async () => {
  const { publish, packaging, filesSource, workingCopies, storage } = setup();
  packaging.current = null;
  filesSource.moduleFiles = moduleModel();
  const { workDir } = await workingCopies.create({ project: PROJECT, model: 'kwork', changeId: 'c-7' });

  await assert.rejects(() => publish.execute({ workDir }), /упаковка комплекта не подготовлена: в S3 нет kit\/current\.json; подготовка — mise run model-versioning-setup/);
  assert.deepEqual(storage.versions, [], 'в S3 записи нет');
});

test('Пакеты драйвера не подготовлены — ошибка окружения из чтения упаковки', async () => {
  const { publish, packaging, filesSource, workingCopies, storage } = setup();
  packaging.current = new EnvironmentError(
    'упаковка комплекта не сходится с описанием kit.json: пакеты драйвера не подготовлены — liquibase_libs/postgresql-42.7.14.jar; подготовка — mise run model-versioning-setup',
  );
  filesSource.moduleFiles = moduleModel();
  const { workDir } = await workingCopies.create({ project: PROJECT, model: 'kwork', changeId: 'c-8' });

  await assert.rejects(() => publish.execute({ workDir }), (error: unknown) => {
    assert.ok(error instanceof EnvironmentError);
    assert.match(error.message, /пакеты драйвера не подготовлены/);
    return true;
  });
  assert.deepEqual(storage.versions, []);
});

test('каталог без записи — отказ', async () => {
  const { publish } = setup();
  const output = await publish.execute({ workDir: '.tmp/model-work/чужой' });
  assert.ok(output.status === 'refused');
  if (output.status === 'refused') {
    assert.match(output.reason, /нет записи/);
  }
});

test('импорт: первая Версия модели проекта из каталога, рабочий каталог убран', async () => {
  const { importModel, filesSource, storage, workingCopies } = setup();
  filesSource.moduleFiles = moduleModel();
  filesSource.applyData = [{ path: 'apply-data/opensearch/order.json', bytes: new Uint8Array(1) }];

  const output = await importModel.execute({ project: PROJECT, from: 'models/kwork' });
  assert.deepEqual(output, {
    status: 'published',
    project: PROJECT,
    version: 'v1',
    reference: { project: PROJECT, version: 'v1', sha256: PUBLISHED_SHA },
  });
  assert.equal(storage.versions.length, 1);
  assert.deepEqual([...workingCopies.records.keys()], [], 'временный рабочий каталог убран');
});

test('Проект уже в S3 — импорт отказывает при манифесте в корне адреса', async () => {
  const { importModel, reader, filesSource } = setup();
  reader.manifest = manifestOf(PUBLISHED_SHA);
  filesSource.moduleFiles = moduleModel();

  const output = await importModel.execute({ project: PROJECT, from: 'models/kwork' });
  assert.deepEqual(output, { status: 'refused', reason: `у проекта ${PROJECT} уже есть манифест в корне адреса — Версия модели опубликована` });
});

test('ссылка не несёт адреса и ключей доступа', async () => {
  const reference: Reference = { project: PROJECT, version: 'v1', sha256: 'a'.repeat(64) };
  const text = JSON.stringify(reference);
  assert.equal(text.includes('http'), false);
  assert.equal(text.includes('accessKey'), false);
  assert.equal(text.includes('secretKey'), false);
});

test('Комплект изменённого Изменения модели: сборка данных с базовым комплектом', async () => {
  const { publish, storage, filesSource, workingCopies, kitDataExport, reader } = setup();
  const { workDir } = await workingCopies.create({ project: PROJECT, model: 'kwork', changeId: 'c-1', baseManifestSha256: 'o'.repeat(64) });
  reader.manifest = manifestOf('o'.repeat(64));
  filesSource.moduleFiles = moduleModel();

  const output = await publish.execute({ workDir });
  assert.equal(output.status, 'published');
  if (output.status !== 'published') return;
  assert.equal(output.version, 'v1');
  assert.deepEqual(
    kitDataExport.calls.map((call) => call.expectsBaseKit === true),
    [true],
    'сборка данных получила базовый комплект',
  );
  assert.equal(storage.versions.length, 1);
});

test('Вторая модель проекта: публикуется как изменённое Изменение — комплект с базовым комплектом проекта, пакеты обеих моделей', async () => {
  const { publish, storage, filesSource, workingCopies, kitDataExport, reader } = setup();
  // Проект уже опубликован первой моделью — сумма манифеста o…64; вторая
  // модель открыта в этом же проекте: базовая сумма — сумма манифеста
  // проекта, а не модели.
  const { workDir } = await workingCopies.create({ project: PROJECT, model: 'user', changeId: 'c-11', baseManifestSha256: 'o'.repeat(64) });
  reader.manifest = manifestOf('o'.repeat(64));
  filesSource.moduleFiles = [
    { path: 'buf.yaml', bytes: new Uint8Array(1) },
    { path: 'proto/experience/achievement_case/v1/achievement_case.proto', bytes: new Uint8Array(2) },
    { path: 'proto/experience/user/v1/user.proto', bytes: new Uint8Array(3) },
  ];

  const output = await publish.execute({ workDir });
  assert.equal(output.status, 'published');
  if (output.status !== 'published') return;
  assert.equal(output.model, 'user');
  assert.deepEqual(Object.keys(output.reference).sort(), ['project', 'sha256', 'version']);
  assert.deepEqual(
    kitDataExport.calls.map((call) => call.expectsBaseKit === true),
    [true],
    'комплект собирается с базовым комплектом проекта',
  );
  assert.deepEqual(
    storage.versions[0].files.filter((file) => file.path.startsWith('model/proto/')).map((file) => file.path),
    ['model/proto/experience/achievement_case/v1/achievement_case.proto', 'model/proto/experience/user/v1/user.proto'],
    'модуль публикации несёт пакеты обеих моделей',
  );
});

test('публикация: нет комплекта базовой Версии модели — отказ кодом 1', async () => {
  const { publish, filesSource, workingCopies, kitDataExport, reader } = setup();
  const { workDir } = await workingCopies.create({ project: PROJECT, model: 'kwork', changeId: 'c-1', baseManifestSha256: 'o'.repeat(64) });
  reader.manifest = manifestOf('o'.repeat(64));
  filesSource.moduleFiles = moduleModel();
  kitDataExport.output = { status: 'incomplete', missing: 'базового комплекта — changelogs/root-changelog.xml' };

  const output = await publish.execute({ workDir });
  assert.deepEqual(output, {
    status: 'refused',
    reason: 'Данные наката неполны: нет базового комплекта — changelogs/root-changelog.xml',
  });
});

test('Публикация требует последнюю базовую Версию модели: сумма манифеста проекта разошлась — отказ без записи в S3', async () => {
  const { publish, storage, filesSource, workingCopies, reader } = setup();
  // Публикация любой модели проекта меняет сумму манифеста: сверка идёт
  // с манифестом проекта, а не с манифестом модели.
  const { workDir } = await workingCopies.create({ project: PROJECT, model: 'user', changeId: 'c-1', baseManifestSha256: 'o'.repeat(64) });
  reader.manifest = manifestOf('x'.repeat(64));
  filesSource.moduleFiles = [
    { path: 'buf.yaml', bytes: new Uint8Array(1) },
    { path: 'proto/experience/achievement_case/v1/achievement_case.proto', bytes: new Uint8Array(2) },
    { path: 'proto/experience/user/v1/user.proto', bytes: new Uint8Array(3) },
  ];

  const output = await publish.execute({ workDir });
  assert.equal(output.status, 'refused');
  if (output.status !== 'refused') return;
  assert.match(output.reason, /базовая Версия модели не последняя: записана сумма манифеста o{64}, а иная сумма манифеста x{64}/);
  assert.equal(storage.versions.length, 0, 'в S3 записи нет');
});

test('публикация: проект опубликован другим Изменением модели — отказ', async () => {
  const { publish, storage, filesSource, workingCopies, reader } = setup();
  // Новое Изменение модели (без базовой суммы), а манифест проекта в S3
  // появился.
  const { workDir } = await workingCopies.create({ project: PROJECT, model: 'kwork', changeId: 'c-2' });
  reader.manifest = manifestOf('x'.repeat(64));
  filesSource.moduleFiles = moduleModel();

  const output = await publish.execute({ workDir });
  assert.equal(output.status, 'refused');
  if (output.status !== 'refused') return;
  assert.match(output.reason, /проект уже опубликован: манифест в корне адреса models\/experience с суммой x{64}/);
  assert.equal(storage.versions.length, 0, 'в S3 записи нет');
});

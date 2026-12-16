// Задача 4.2: публикация и импорт — полный материал, номера по порядку,
// идемпотентная повторная публикация, отказы кодом 1 (нет модуля модели,
// неполные Данные наката, модель уже в S3), комплект публикации равен
// экспорту комплекта.
// Задача 3.1 изменения apply-data-history: комплект раскладывается по местам —
// changeset kit/changelogs/objects/** в историю наката, прочее — в файлы
// Версии модели; накопительная сборка передаёт expectsBaseKit: true.

import test from 'node:test';
import assert from 'node:assert/strict';
import { PublishVersionUseCase } from '../../../src/data-model/versioning/application/publish-version.ts';
import { ImportModelUseCase } from '../../../src/data-model/versioning/application/import-model.ts';
import type {
  ChangeIdGenerator,
  KitMemoryExport,
  VersioningReader,
  WorkingCopyRecord,
  WorkingCopies,
  WorkingFilesSource,
} from '../../../src/data-model/versioning/application/contracts.ts';
import type { ExportApplyDataKitOutput } from '../../../src/data-model/apply/index.ts';
import type { KitFile } from '../../../src/data-model/apply/index.ts';
import type {
  DraftSnapshot,
  ModelStorage,
  PublishedVersion,
  Reference,
  StoredFile,
  VersionSnapshot,
} from '../../../src/data-model/versioning/domain/versioning.ts';

const KIT_FILES: readonly KitFile[] = [
  { path: 'changelogs/root-changelog.xml', bytes: new TextEncoder().encode('<r/>') },
  { path: 'changelogs/objects/types/Version20261216000000_create_type_role.sql', bytes: new TextEncoder().encode('-- тип') },
  { path: 'opensearch/order.json', bytes: new TextEncoder().encode('{}') },
  { path: 'manifest.json', bytes: new TextEncoder().encode('{}') },
];

class MemoryWorkingCopies implements WorkingCopies {
  readonly records = new Map<string, WorkingCopyRecord>();

  async create(input: { model: string; changeId: string; baseVersion?: number }): Promise<{ workDir: string }> {
    const workDir = `.tmp/model-work/${input.changeId}`;
    const record: WorkingCopyRecord = {
      model: input.model,
      changeId: input.changeId,
      ...(input.baseVersion === undefined ? {} : { baseVersion: input.baseVersion }),
    };
    this.records.set(workDir, record);
    return { workDir };
  }

  async record(workDir: string): Promise<WorkingCopyRecord | null> {
    return this.records.get(workDir) ?? null;
  }

  async markPublished(workDir: string, version: number, manifestSha256: string): Promise<void> {
    const record = this.records.get(workDir);
    if (record !== undefined) {
      this.records.set(workDir, { ...record, publishedVersion: version, publishedSha256: manifestSha256 });
    }
  }

  async writeFiles(): Promise<void> {}

  async remove(workDir: string): Promise<void> {
    this.records.delete(workDir);
  }
}

class MemoryReader implements VersioningReader {
  latest: { version: number; manifestSha256: string } | null = null;

  async latestVersion(): Promise<{ version: number; manifestSha256: string } | null> {
    return this.latest;
  }

  async readVersionFiles(): Promise<readonly StoredFile[] | null> {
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

class MemoryKitExport implements KitMemoryExport {
  output: ExportApplyDataKitOutput = { status: 'written', manifest: { origin: '', files: [], applyCommands: [], consumerParameters: [] } };
  readonly assembly: readonly KitFile[] = KIT_FILES;

  async assemble(): Promise<ExportApplyDataKitOutput> {
    return this.output;
  }

  files(): readonly KitFile[] {
    return this.assembly;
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
      manifest: { model: snapshot.model, version: snapshot.version, files: [] },
      manifestSha256: `v${snapshot.version}`,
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
  const kitExport = new MemoryKitExport();
  const publish = new PublishVersionUseCase({ storage, reader, workingCopies, filesSource, kitExport: () => kitExport });
  const changeIds = new SeqChangeIds();
  const importModel = new ImportModelUseCase({ reader, workingCopies, filesSource, changeIds, publish });
  return { reader, workingCopies, filesSource, storage, kitExport, publish, importModel };
}

function moduleModel(): readonly StoredFile[] {
  return [
    { path: 'buf.yaml', bytes: new Uint8Array(1) },
    { path: 'proto/kwork/model.proto', bytes: new Uint8Array(2) },
  ];
}

test('публикация: Версия модели 1, комплект — в kit/, модуль — в model/', async () => {
  const { publish, storage, filesSource, workingCopies } = setup();
  const { workDir } = await workingCopies.create({ model: 'kwork', changeId: 'c-1' });
  filesSource.moduleFiles = moduleModel();

  const output = await publish.execute({ workDir });
  assert.deepEqual(output, {
    status: 'published',
    model: 'kwork',
    version: 1,
    reference: { model: 'kwork', version: 1, sha256: 'v1' },
  });
  assert.deepEqual(
    storage.versions[0].files.map((file) => file.path),
    [
      'model/buf.yaml',
      'model/proto/kwork/model.proto',
      'kit/changelogs/root-changelog.xml',
      'kit/opensearch/order.json',
      'kit/manifest.json',
    ],
  );
  assert.deepEqual(
    storage.versions[0].history.map((file) => file.path),
    ['kit/changelogs/objects/types/Version20261216000000_create_type_role.sql'],
    'changeset комплекта — в истории наката, в файлах Версии модели их нет',
  );
});

test('публикация: номер — следующий за последним опубликованным', async () => {
  const { publish, reader, workingCopies, filesSource } = setup();
  reader.latest = { version: 3, manifestSha256: 'v3' };
  filesSource.moduleFiles = moduleModel();
  const { workDir } = await workingCopies.create({ model: 'kwork', changeId: 'c-2' });

  const output = await publish.execute({ workDir });
  assert.ok(output.status === 'published');
  if (output.status === 'published') {
    assert.equal(output.version, 4);
  }
});

test('повторная публикация того же Изменения — прежняя ссылка, новой версии нет', async () => {
  const { publish, workingCopies, filesSource, storage } = setup();
  filesSource.moduleFiles = moduleModel();
  const { workDir } = await workingCopies.create({ model: 'kwork', changeId: 'c-3' });

  const first = await publish.execute({ workDir });
  const second = await publish.execute({ workDir });
  assert.deepEqual(first, second);
  assert.equal(storage.versions.length, 1, 'новой версии не создано');
});

test('нет модуля модели — отказ, в S3 записи нет', async () => {
  const { publish, workingCopies, storage } = setup();
  const { workDir } = await workingCopies.create({ model: 'kwork', changeId: 'c-4' });

  const output = await publish.execute({ workDir });
  assert.equal(output.status, 'refused');
  if (output.status === 'refused') {
    assert.match(output.reason, /для публикации нет модуля модели — buf\.yaml/);
  }
  assert.deepEqual(storage.versions, []);
});

test('нет proto-файла модели — отказ', async () => {
  const { publish, workingCopies, filesSource } = setup();
  filesSource.moduleFiles = [{ path: 'buf.yaml', bytes: new Uint8Array(1) }];
  const { workDir } = await workingCopies.create({ model: 'kwork', changeId: 'c-5' });

  const output = await publish.execute({ workDir });
  assert.ok(output.status === 'refused');
  if (output.status === 'refused') {
    assert.match(output.reason, /proto\/<пакет>\/model\.proto/);
  }
});

test('Данные наката неполны — отказ с именем отсутствующего', async () => {
  const { publish, kitExport, filesSource, workingCopies } = setup();
  filesSource.moduleFiles = moduleModel();
  kitExport.output = { status: 'incomplete', missing: 'changelogs/root-changelog.xml' };
  const { workDir } = await workingCopies.create({ model: 'kwork', changeId: 'c-6' });

  const output = await publish.execute({ workDir });
  assert.deepEqual(output, { status: 'refused', reason: 'Данные наката неполны: нет changelogs/root-changelog.xml' });
});

test('каталог без записи — отказ', async () => {
  const { publish } = setup();
  const output = await publish.execute({ workDir: '.tmp/model-work/чужой' });
  assert.ok(output.status === 'refused');
  if (output.status === 'refused') {
    assert.match(output.reason, /нет записи/);
  }
});

test('импорт: Версия модели 1 из каталога, рабочий каталог убран', async () => {
  const { importModel, filesSource, storage, workingCopies, reader } = setup();
  filesSource.moduleFiles = moduleModel();
  filesSource.applyData = [{ path: 'apply-data/opensearch/order.json', bytes: new Uint8Array(1) }];

  const output = await importModel.execute({ model: 'kwork', from: 'models/kwork' });
  assert.deepEqual(output, {
    status: 'published',
    model: 'kwork',
    version: 1,
    reference: { model: 'kwork', version: 1, sha256: 'v1' },
  });
  assert.equal(storage.versions.length, 1);
  assert.deepEqual([...workingCopies.records.keys()], [], 'временный рабочий каталог убран');
  assert.equal(reader.latest === null, true, 'заглушка не обновляет latest — проверяет только сценарий');
});

test('импорт модели с Версией модели — отказ', async () => {
  const { importModel, reader, filesSource } = setup();
  reader.latest = { version: 1, manifestSha256: 'v1' };
  filesSource.moduleFiles = moduleModel();

  const output = await importModel.execute({ model: 'kwork', from: 'models/kwork' });
  assert.deepEqual(output, { status: 'refused', reason: 'у модели kwork уже есть Версия модели 1' });
});

test('ссылка не несёт адреса и ключей доступа', async () => {
  const reference: Reference = { model: 'kwork', version: 2, sha256: 'a'.repeat(64) };
  const text = JSON.stringify(reference);
  assert.equal(text.includes('http'), false);
  assert.equal(text.includes('accessKey'), false);
  assert.equal(text.includes('secretKey'), false);
});

// Задача 5.2: публикация изменённого Изменения модели — накопительный
// комплект, равенство экспорту, требование последней базовой Версии модели.

test('публикация изменённого Изменения модели: сборка с базовым комплектом', async () => {
  const { publish, storage, filesSource, workingCopies, kitExport, reader } = setup();
  const { workDir } = await workingCopies.create({ model: 'kwork', changeId: 'c-1', baseVersion: 2 });
  reader.latest = { version: 2, manifestSha256: 'v2' };
  filesSource.moduleFiles = moduleModel();

  const assemblyCalls: { readonly origin: string; readonly expectsBaseKit?: boolean }[] = [];
  kitExport.assemble = async (input?: { readonly origin?: string; readonly expectsBaseKit?: boolean }) => {
    assemblyCalls.push({ origin: input?.origin ?? '', ...(input?.expectsBaseKit === undefined ? {} : { expectsBaseKit: input.expectsBaseKit }) });
    return { status: 'written', manifest: { origin: '', files: [], applyCommands: [], consumerParameters: [] } };
  };

  const output = await publish.execute({ workDir });
  assert.equal(output.status, 'published');
  if (output.status !== 'published') return;
  assert.equal(output.version, 3, 'номер — следующий за базовой');
  assert.deepEqual(
    assemblyCalls.map((call) => call.expectsBaseKit === true),
    [true],
    'сборка комплекта получила базовый комплект',
  );
  assert.equal(storage.versions.length, 1);
});

test('публикация: нет комплекта базовой Версии модели — отказ кодом 1', async () => {
  const { publish, filesSource, workingCopies, kitExport, reader } = setup();
  const { workDir } = await workingCopies.create({ model: 'kwork', changeId: 'c-1', baseVersion: 2 });
  reader.latest = { version: 2, manifestSha256: 'v2' };
  filesSource.moduleFiles = moduleModel();
  kitExport.output = { status: 'incomplete', missing: 'базового комплекта — changelogs/root-changelog.xml' };

  const output = await publish.execute({ workDir });
  assert.deepEqual(output, {
    status: 'refused',
    reason: 'Данные наката неполны: нет базового комплекта — changelogs/root-changelog.xml',
  });
});

test('публикация: базовая Версия модели не последняя — отказ без записи в S3', async () => {
  const { publish, storage, filesSource, workingCopies, reader } = setup();
  const { workDir } = await workingCopies.create({ model: 'kwork', changeId: 'c-1', baseVersion: 2 });
  reader.latest = { version: 3, manifestSha256: 'v3' };
  filesSource.moduleFiles = moduleModel();

  const output = await publish.execute({ workDir });
  assert.equal(output.status, 'refused');
  if (output.status !== 'refused') return;
  assert.match(output.reason, /базовая Версия модели 2 не последняя — опубликована Версия модели 3/);
  assert.equal(storage.versions.length, 0, 'в S3 записи нет');
});

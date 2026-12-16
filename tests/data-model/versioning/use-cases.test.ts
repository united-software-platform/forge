// Задача 3.3: сценарии open, save и clean на заглушках портов — новое и
// изменённое открытие, добавление и удаление файлов в зеркале черновика,
// каталог без записи, повторная очистка.

import test from 'node:test';
import assert from 'node:assert/strict';
import { OpenChangeUseCase } from '../../../src/data-model/versioning/application/open-change.ts';
import { SaveDraftUseCase } from '../../../src/data-model/versioning/application/save-draft.ts';
import { CleanWorkingCopyUseCase } from '../../../src/data-model/versioning/application/clean-working-copy.ts';
import type {
  ChangeIdGenerator,
  LatestVersion,
  VersioningReader,
  WorkingCopyRecord,
  WorkingCopies,
  WorkingFilesSource,
} from '../../../src/data-model/versioning/application/contracts.ts';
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

  async writeFiles(workDir: string, files: readonly StoredFile[]): Promise<void> {
    this.written.push({ workDir, files });
  }

  async remove(workDir: string): Promise<void> {
    this.removed.push(workDir);
    this.records.delete(workDir);
  }
}

class MemoryReader implements VersioningReader {
  latest: LatestVersion | null = null;
  versionFiles = new Map<string, readonly StoredFile[]>();

  async latestVersion(model: string): Promise<LatestVersion | null> {
    return this.latest === null ? null : { ...this.latest };
  }

  async readVersionFiles(model: string, version: number, area: 'model' | 'kit'): Promise<readonly StoredFile[] | null> {
    return this.versionFiles.get(`${model}/${version}/${area}`) ?? null;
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
    return { manifest: { model: snapshot.model, version: snapshot.version, files: [] }, manifestSha256: 'm'.repeat(64) };
  }
}

function setup() {
  const reader = new MemoryReader();
  const workingCopies = new MemoryWorkingCopies();
  const changeIds = new MemoryChangeIds();
  const storage = new MemoryStorage();
  const filesSource = new MemoryFilesSource();
  return {
    reader,
    workingCopies,
    changeIds,
    storage,
    filesSource,
    open: new OpenChangeUseCase({ reader, workingCopies, changeIds }),
    save: new SaveDraftUseCase({ storage, workingCopies, filesSource }),
    clean: new CleanWorkingCopyUseCase({ workingCopies }),
  };
}

test('открытие новой модели: пустой рабочий каталог, вид — новое', async () => {
  const { open } = setup();
  const output = await open.execute({ model: 'kwork' });
  assert.deepEqual(output, {
    status: 'opened',
    workDir: '.tmp/model-work/c-1',
    changeId: 'c-1',
    model: 'kwork',
    kind: 'new',
  });
});

test('открытие поверх Версии модели раскладки 2: changeset из истории, Index JSON из области версии — в base/kit/', async () => {
  const { reader, open, workingCopies } = setup();
  reader.latest = { version: 3, manifestSha256: 'a'.repeat(64) };
  reader.versionFiles.set(
    'kwork/3/model',
    [
      { path: 'model/buf.yaml', bytes: new TextEncoder().encode('b') },
      { path: 'model/proto/kwork/model.proto', bytes: new TextEncoder().encode('p') },
    ],
  );
  // Заглушка порта чтения возвращает файлы по путям манифеста: раскладку 2
  // порт разрешает сам — changeset приходят ключами истории, Index JSON
  // и дополнения mapping — ключами области Версии модели.
  reader.versionFiles.set(
    'kwork/3/kit',
    [
      { path: 'kit/changelogs/root-changelog.xml', bytes: new TextEncoder().encode('<root/>') },
      { path: 'kit/changelogs/objects/types/Version20261210000000_create_type_role.sql', bytes: new TextEncoder().encode('-- sql') },
      { path: 'kit/opensearch/order.json', bytes: new TextEncoder().encode('{}') },
      { path: 'kit/opensearch-mapping/order.json', bytes: new TextEncoder().encode('{"дополнение":1}') },
      { path: 'kit/liquibase_libs/postgresql.jar', bytes: new TextEncoder().encode('jar') },
      { path: 'kit/README.md', bytes: new TextEncoder().encode('readme') },
      { path: 'kit/apply.sh', bytes: new TextEncoder().encode('#!/bin/bash') },
      { path: 'kit/manifest.json', bytes: new TextEncoder().encode('{}') },
    ],
  );

  const output = await open.execute({ model: 'kwork' });
  assert.deepEqual(output, {
    status: 'opened',
    workDir: '.tmp/model-work/c-1',
    changeId: 'c-1',
    model: 'kwork',
    kind: 'changed',
    baseVersion: 3,
    baseKitDir: '.tmp/model-work/c-1/base/kit',
  });
  assert.deepEqual(
    workingCopies.written[0].files.map((file) => file.path),
    ['buf.yaml', 'proto/kwork/model.proto'],
    'модуль модели — в корень рабочего каталога',
  );
  assert.deepEqual(
    workingCopies.written[1].files.map((file) => file.path),
    [
      'base/kit/changelogs/root-changelog.xml',
      'base/kit/changelogs/objects/types/Version20261210000000_create_type_role.sql',
      'base/kit/opensearch/order.json',
      'base/kit/opensearch-mapping/order.json',
    ],
    'в base/kit/ — changeset истории, Index JSON и дополнения mapping, без драйвера, инструкции, сценария и манифеста комплекта',
  );
});

test('открытие поверх Версии модели прежней раскладки: base/kit/ как прежде', async () => {
  const { reader, open, workingCopies } = setup();
  reader.latest = { version: 2, manifestSha256: 'a'.repeat(64) };
  reader.versionFiles.set(
    'kwork/2/model',
    [
      { path: 'model/buf.yaml', bytes: new TextEncoder().encode('b') },
      { path: 'model/proto/kwork/model.proto', bytes: new TextEncoder().encode('p') },
    ],
  );
  reader.versionFiles.set(
    'kwork/2/kit',
    [
      { path: 'kit/changelogs/root-changelog.xml', bytes: new TextEncoder().encode('<root/>') },
      { path: 'kit/changelogs/objects/types/Version20261210000000_create_type_role.sql', bytes: new TextEncoder().encode('-- sql') },
      { path: 'kit/opensearch/order.json', bytes: new TextEncoder().encode('{}') },
      { path: 'kit/liquibase_libs/postgresql.jar', bytes: new TextEncoder().encode('jar') },
      { path: 'kit/README.md', bytes: new TextEncoder().encode('readme') },
      { path: 'kit/apply.sh', bytes: new TextEncoder().encode('#!/bin/bash') },
      { path: 'kit/manifest.json', bytes: new TextEncoder().encode('{}') },
    ],
  );

  const output = await open.execute({ model: 'kwork' });
  assert.ok(output.status === 'opened');
  if (output.status !== 'opened') return;
  assert.equal(output.kind, 'changed');
  assert.equal(output.baseVersion, 2);
  assert.deepEqual(
    workingCopies.written[1].files.map((file) => file.path),
    [
      'base/kit/changelogs/root-changelog.xml',
      'base/kit/changelogs/objects/types/Version20261210000000_create_type_role.sql',
      'base/kit/opensearch/order.json',
    ],
    'комплект прежней раскладки собирается по манифесту тем же составом',
  );
});

test('базовая версия неполна — отказ', async () => {
  const { reader, open } = setup();
  reader.latest = { version: 3, manifestSha256: 'a'.repeat(64) };
  const output = await open.execute({ model: 'kwork' });
  assert.equal(output.status, 'refused');
  if (output.status === 'refused') {
    assert.match(output.reason, /базовая Версия модели 3 не читается/);
  }
});

test('каждое открытие — свой идентификатор и каталог', async () => {
  const { open } = setup();
  const first = await open.execute({ model: 'kwork' });
  const second = await open.execute({ model: 'kwork' });
  assert.ok(first.status === 'opened' && second.status === 'opened');
  if (first.status === 'opened' && second.status === 'opened') {
    assert.notEqual(first.changeId, second.changeId);
    assert.notEqual(first.workDir, second.workDir);
  }
});

test('сохранение: модуль — в model/, Данные наката — в apply-data/', async () => {
  const { open, save, storage, filesSource } = setup();
  const opened = await open.execute({ model: 'kwork' });
  assert.ok(opened.status === 'opened');

  filesSource.moduleFiles = [{ path: 'buf.yaml', bytes: new Uint8Array(1) }, { path: 'proto/k/model.proto', bytes: new Uint8Array(2) }];
  filesSource.applyData = [{ path: 'apply-data/opensearch/customer.json', bytes: new Uint8Array(3) }];

  const output = await save.execute({ workDir: opened.workDir });
  assert.deepEqual(output, { status: 'saved', model: 'kwork', changeId: 'c-1', files: 3 });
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
  const opened = await open.execute({ model: 'kwork' });
  assert.ok(opened.status === 'opened');

  const cleaned = await clean.execute({ workDir: opened.workDir });
  assert.deepEqual(cleaned, { status: 'cleaned', workDir: opened.workDir });
  assert.deepEqual(workingCopies.removed, [opened.workDir]);

  const second = await clean.execute({ workDir: opened.workDir });
  assert.equal(second.status, 'refused');
});

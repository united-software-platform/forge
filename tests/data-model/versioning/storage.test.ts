// Задача 3.1: хранилище по раскладке S3 на заглушке клиента — зеркало
// черновика с удалением исчезнувших файлов, манифест замыкает публикацию,
// номер по порядку, прежняя версия не меняется.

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

/** Заглушка клиента S3: объекты в памяти с той же семантикой путей. */
class MemoryS3 implements S3ObjectStore {
  readonly objects = new Map<string, Uint8Array>();
  readonly puts: string[] = [];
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
    return this.objects.get(key) ?? null;
  }

  async putObject(key: string, bytes: Uint8Array): Promise<void> {
    this.requireBucket();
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

test('публикация: файлы, манифест, latest.json; номер по порядку', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const storage = new S3ModelStorage(s3);
  const reader = new S3VersioningReader(s3);

  const published = await storage.publishVersion({
    model: 'kwork',
    version: 1,
    files: [stored('model/buf.yaml', 'b'), stored('kit/manifest.json', 'm')],
  });

  const manifestKey = 'models/kwork/versions/1/manifest.json';
  assert.ok(s3.objects.has(manifestKey), 'манифест записан');
  assert.equal(s3.puts.indexOf(manifestKey) < s3.puts.indexOf('models/kwork/versions/1/model/buf.yaml'), false, 'файлы раньше манифеста');
  assert.equal(s3.puts.indexOf('models/kwork/latest.json'), s3.puts.length - 1, 'latest.json замыкает публикацию');

  const manifestJson = new TextDecoder().decode(s3.objects.get(manifestKey) ?? new Uint8Array(0));
  const manifest = JSON.parse(manifestJson) as { readonly files: readonly { readonly path: string; readonly sha256: string; readonly size: number }[] };
  assert.deepEqual(
    manifest.files.map((entry) => entry.path),
    ['model/buf.yaml', 'kit/manifest.json'],
  );
  assert.equal(manifest.files[0].sha256, createHash('sha256').update('b').digest('hex'));
  assert.ok(!manifest.files.some((entry) => entry.path === 'manifest.json'), 'манифест себя не перечисляет');

  const latest = await reader.latestVersion('kwork');
  assert.deepEqual(latest, { version: 1, manifestSha256: published.manifestSha256 });
  assert.equal(
    published.manifestSha256,
    createHash('sha256').update(s3.objects.get(manifestKey) ?? new Uint8Array(0)).digest('hex'),
  );
});

test('повторная публикация той же версии — ошибка, версия не меняется', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const storage = new S3ModelStorage(s3);

  await storage.publishVersion({ model: 'kwork', version: 1, files: [stored('model/buf.yaml', 'b')] });
  await assert.rejects(() => storage.publishVersion({ model: 'kwork', version: 1, files: [stored('model/buf.yaml', 'другое')] }));

  const second = await storage.publishVersion({ model: 'kwork', version: 2, files: [stored('model/buf.yaml', 'v2')] });
  assert.equal(second.manifest.version, 2);
  assert.equal(new TextDecoder().decode(s3.objects.get('models/kwork/versions/1/model/buf.yaml') ?? new Uint8Array(0)), 'b', 'версия 1 не изменилась');
});

test('чтение файлов версии по манифесту; битый файл — ошибка окружения', async () => {
  const s3 = new MemoryS3();
  s3.createBucket();
  const storage = new S3ModelStorage(s3);
  const reader = new S3VersioningReader(s3);

  await storage.publishVersion({
    model: 'kwork',
    version: 1,
    files: [stored('model/buf.yaml', 'b'), stored('kit/README.md', 'r')],
  });

  const modelFiles = await reader.readVersionFiles('kwork', 1, 'model');
  assert.ok(modelFiles !== null);
  assert.deepEqual(
    modelFiles.map((file) => file.path),
    ['model/buf.yaml'],
  );

  s3.objects.set('models/kwork/versions/1/model/buf.yaml', new TextEncoder().encode('испорчен'));
  await assert.rejects(() => reader.readVersionFiles('kwork', 1, 'model'), /не сходится с манифестом/);

  const absent = await reader.readVersionFiles('kwork', 99, 'model');
  assert.equal(absent, null, 'версии нет — null');
});

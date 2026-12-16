// Реализация хранилища по раскладке S3 над клиентом:
//   models/<модель>/latest.json
//   models/<модель>/changelog/objects/<вид>/…          история наката — только дополняется
//   models/<модель>/versions/<номер>/{manifest.json, model/**, opensearch/**, opensearch-mapping/**, kit/**}
//   models/<модель>/changes/<идентификатор>/{files.json, model/**, apply-data/**}
// Версия модели хранит состояние и упаковку комплекта; changeset комплекта —
// в истории наката changelog/, общей на модель. Черновик — зеркало: прежний
// перечень даёт исчезнувшие файлы, новый перечень замыкает запись. Публикация
// пишет историю наката, затем файлы версии, затем манифест версии (layout: 2,
// каждая запись — с ключом в области модели), затем latest.json — версия
// считается опубликованной при манифесте. История только дополняется чтением
// перед записью: существующий файл с той же суммой пропускается, с иной —
// отказ до всякой записи. Прежние версии не перезаписываются: манифест уже
// есть — ошибка вызова. Прежняя раскладка — комплект целиком в области
// версии, манифест без поля layout — читается по номеру версии и пути.

import { createHash } from 'node:crypto';
import { EnvironmentError } from '../../shared/index.ts';
import {
  entryKeyOf,
  storageKeyOf,
} from '../domain/versioning.ts';
import type {
  DraftSnapshot,
  ModelStorage,
  PublishedVersion,
  StoredFile,
  VersionManifest,
  VersionManifestEntry,
  VersionSnapshot,
} from '../domain/versioning.ts';
import type { LatestVersion, VersioningReader } from '../application/contracts.ts';
import type { S3ObjectStore } from './s3-client.ts';

/** Перечень последней записи черновика: файлы области Изменения модели. */
interface DraftFilesRecord {
  readonly files: readonly string[];
}

const LATEST_PATH = 'latest.json';

function modelRoot(model: string): string {
  return `models/${model}`;
}

function changeRoot(model: string, changeId: string): string {
  return `${modelRoot(model)}/changes/${changeId}`;
}

function versionRoot(model: string, version: number): string {
  return `${modelRoot(model)}/versions/${version}`;
}

function decodeJson<T>(bytes: Uint8Array | null, what: string): T {
  if (bytes === null) {
    throw new EnvironmentError(`${what} не найден в S3`);
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as T;
  } catch (error) {
    const cause = error instanceof Error ? error.message : String(error);
    throw new EnvironmentError(`${what} не разобран: ${cause}`);
  }
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Хранилище моделей в S3: запись черновика и публикация версии. */
export class S3ModelStorage implements ModelStorage {
  private readonly s3: S3ObjectStore;

  constructor(s3: S3ObjectStore) {
    this.s3 = s3;
  }

  async recordDraft(snapshot: DraftSnapshot): Promise<void> {
    const root = changeRoot(snapshot.model, snapshot.changeId);

    // Прежний перечень — что удалить; его отсутствие — первая запись.
    const previousBytes = await this.s3.getObject(`${root}/files.json`);
    const previous = previousBytes === null ? [] : decodeJson<DraftFilesRecord>(previousBytes, 'перечень черновика').files;

    const current = snapshot.files.map((file) => file.path);
    for (const gone of previous.filter((path) => !current.includes(path))) {
      await this.s3.deleteObject(`${root}/${gone}`);
    }
    for (const file of snapshot.files) {
      await this.s3.putObject(`${root}/${file.path}`, file.bytes);
    }
    const record: DraftFilesRecord = { files: current };
    await this.s3.putObject(`${root}/files.json`, new TextEncoder().encode(`${JSON.stringify(record)}\n`));
  }

  async publishVersion(snapshot: VersionSnapshot): Promise<PublishedVersion> {
    const root = versionRoot(snapshot.model, snapshot.version);
    const manifestBytes = await this.s3.getObject(`${root}/manifest.json`);
    if (manifestBytes !== null) {
      throw new Error(`Версия модели ${snapshot.model}/${snapshot.version} уже опубликована`);
    }

    // История наката только дополняется: все ключи читаются до первой записи,
    // поэтому конфликт оставляет S3 без изменений. Существующий файл с той же
    // суммой пропускается, с иной — отказ; изменения базовой Версии модели
    // прежней раскладки садятся в историю тем же правилом.
    const historyEntries: VersionManifestEntry[] = [];
    const historyWrites: { readonly key: string; readonly bytes: Uint8Array }[] = [];
    for (const file of snapshot.history) {
      const relativeKey = storageKeyOf(snapshot.version, file.path);
      const sum = sha256(file.bytes);
      const existing = await this.s3.getObject(`${modelRoot(snapshot.model)}/${relativeKey}`);
      if (existing === null) {
        historyWrites.push({ key: `${modelRoot(snapshot.model)}/${relativeKey}`, bytes: file.bytes });
      } else if (sha256(existing) !== sum) {
        throw new Error(`в истории наката есть файл с тем же именем, но иной суммой: ${file.path}`);
      }
      historyEntries.push({ path: file.path, key: relativeKey, sha256: sum, size: file.bytes.length });
    }
    for (const write of historyWrites) {
      await this.s3.putObject(write.key, write.bytes);
    }

    // Файлы Версии модели — состояние и упаковка комплекта; манифест
    // перечисляет и их, и changeset истории, каждый — с ключом в области
    // модели и полем раскладки.
    const entries: VersionManifestEntry[] = [
      ...historyEntries,
      ...snapshot.files.map((file) => ({
        path: file.path,
        key: storageKeyOf(snapshot.version, file.path),
        sha256: sha256(file.bytes),
        size: file.bytes.length,
      })),
    ];
    for (const file of snapshot.files) {
      await this.s3.putObject(`${modelRoot(snapshot.model)}/${storageKeyOf(snapshot.version, file.path)}`, file.bytes);
    }
    const manifest: VersionManifest = { model: snapshot.model, version: snapshot.version, layout: 2, files: entries };
    const manifestJson = new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`);
    await this.s3.putObject(`${root}/manifest.json`, manifestJson);

    const latest: LatestVersion = { version: snapshot.version, manifestSha256: sha256(manifestJson) };
    await this.s3.putObject(`${modelRoot(snapshot.model)}/${LATEST_PATH}`, new TextEncoder().encode(`${JSON.stringify(latest)}\n`));
    return { manifest, manifestSha256: latest.manifestSha256 };
  }
}

/** Чтение хранилища: latest.json и файлы Версии модели по манифесту —
 *  каждый файл читается по ключу манифеста в области модели, поддерживаются
 *  обе раскладки, каждый файл сверяется контрольной суммой манифеста. */
export class S3VersioningReader implements VersioningReader {
  private readonly s3: S3ObjectStore;

  constructor(s3: S3ObjectStore) {
    this.s3 = s3;
  }

  async latestVersion(model: string): Promise<LatestVersion | null> {
    const bytes = await this.s3.getObject(`${modelRoot(model)}/${LATEST_PATH}`);
    return bytes === null ? null : decodeJson<LatestVersion>(bytes, 'latest.json');
  }

  async readVersionFiles(model: string, version: number, area: 'model' | 'kit'): Promise<readonly StoredFile[] | null> {
    const root = versionRoot(model, version);
    const manifestBytes = await this.s3.getObject(`${root}/manifest.json`);
    if (manifestBytes === null) {
      return null;
    }
    const manifest = decodeJson<VersionManifest>(manifestBytes, 'манифест версии');
    const files: StoredFile[] = [];
    for (const entry of manifest.files) {
      if (!entry.path.startsWith(`${area}/`)) {
        continue;
      }
      const bytes = await this.s3.getObject(`${modelRoot(model)}/${entryKeyOf(manifest, entry)}`);
      if (bytes === null || sha256(bytes) !== entry.sha256 || bytes.length !== entry.size) {
        throw new EnvironmentError(
          `файл версии не сходится с манифестом: ${model}/${version}/${entry.path}`,
        );
      }
      files.push({ path: entry.path, bytes });
    }
    return files;
  }
}

/** Подготовка бакета над клиентом S3. */
export class S3BucketSetup {
  private readonly s3: S3ObjectStore;

  constructor(s3: S3ObjectStore) {
    this.s3 = s3;
  }

  async ensure(): Promise<'created' | 'exists'> {
    if (await this.s3.headBucket()) {
      return 'exists';
    }
    await this.s3.createBucket();
    return 'created';
  }
}

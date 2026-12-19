// Реализация хранилища по раскладке S3 из трёх областей:
//   models/<проект>/<модель>/model/latest.json
//   models/<проект>/<модель>/apply-data/changelogs/objects/<вид>/…   история наката — только дополняется
//   models/<проект>/<модель>/apply-data/<номер>/{changelogs/root-changelog.xml, opensearch/**, opensearch-mapping/**, kit-manifest.json}
//   models/<проект>/<модель>/model/<номер>/{manifest.json, buf.yaml, forge.yaml, proto/**, vendor/**}
//   models/<проект>/<модель>/changes/<идентификатор>/{files.json, model/**, apply-data/**}
//   kit/current.json, kit/<сумма описания>/{kit.json, README.md, apply.sh, liquibase_libs/**}   упаковка — вне модели
// Черновик — зеркало: прежний перечень даёт исчезнувшие файлы, новый
// перечень замыкает запись. Публикация пишет историю наката, затем файлы
// версии, затем манифест версии (layout: 3, каждая запись — с ключом
// от корня бакета), затем model/latest.json — версия считается
// опубликованной при манифесте. Упаковку публикация не пишет: её записывает
// подготовка бакета, читатель S3PackagingReader сверяет файлы по суммам
// описания kit.json. История только дополняется чтением перед записью:
// существующий файл с той же суммой пропускается, с иной — отказ до всякой
// записи. Прежние версии не перезаписываются: манифест уже есть — ошибка
// вызова. Прежние раскладки читает только мост Рабочего процесса.

import { createHash } from 'node:crypto';
import { EnvironmentError } from '../../shared/index.ts';
import {
  entryKeyOf,
  packagingKeyOf,
  storageKeyOf,
  ModelAddress,
} from '../domain/versioning.ts';
import type {
  DraftSnapshot,
  ModelStorage,
  PublishedVersion,
  StoredFile,
  VersionManifest,
  VersionManifestEntry,
  VersionPackaging,
  VersionSnapshot,
} from '../domain/versioning.ts';
import type { LatestVersion, PackagingReader, VersioningReader } from '../application/contracts.ts';
import type { KitPackaging, KitPackagingDescription } from '../../apply/index.ts';
import type { BucketLifecycle, S3ObjectStore } from './s3-client.ts';

/** Перечень последней записи черновика: файлы области Изменения модели. */
interface DraftFilesRecord {
  readonly files: readonly string[];
}

/** Тег черновика: по нему правило lifecycle бакета удаляет объекты
 *  черновика через семь дней от последней записи. */
const DRAFT_TAGS = { 'forge-kind': 'draft' } as const;

/** kit/current.json: сумма описания kit.json действующей упаковки. */
interface CurrentPackaging {
  readonly sha256: string;
}

const LATEST_PATH = 'model/latest.json';
const KIT_CURRENT_KEY = 'kit/current.json';

function modelRoot(project: string, model: string): string {
  return `models/${project}/${model}`;
}

function changeRoot(project: string, model: string, changeId: string): string {
  return `${modelRoot(project, model)}/changes/${changeId}`;
}

function versionRoot(project: string, model: string, version: number): string {
  return `${modelRoot(project, model)}/model/${version}`;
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
    const root = changeRoot(snapshot.project, snapshot.model, snapshot.changeId);

    // Прежний перечень — что удалить; его отсутствие — первая запись.
    const previousBytes = await this.s3.getObject(`${root}/files.json`);
    const previous = previousBytes === null ? [] : decodeJson<DraftFilesRecord>(previousBytes, 'перечень черновика').files;

    // Каждая запись перезаписывает все файлы черновика — с тегом: срок
    // жизни считается от последней записи, и неизменившийся файл истекал бы
    // раньше её. files.json замыкает запись.
    const current = snapshot.files.map((file) => file.path);
    for (const gone of previous.filter((path) => !current.includes(path))) {
      await this.s3.deleteObject(`${root}/${gone}`);
    }
    for (const file of snapshot.files) {
      await this.s3.putObject(`${root}/${file.path}`, file.bytes, DRAFT_TAGS);
    }
    const record: DraftFilesRecord = { files: current };
    await this.s3.putObject(`${root}/files.json`, new TextEncoder().encode(`${JSON.stringify(record)}\n`), DRAFT_TAGS);
  }

  async publishVersion(snapshot: VersionSnapshot): Promise<PublishedVersion> {
    const address = ModelAddress.from(snapshot.project, snapshot.model);
    const root = versionRoot(snapshot.project, snapshot.model, snapshot.version);
    const manifestBytes = await this.s3.getObject(`${root}/manifest.json`);
    if (manifestBytes !== null) {
      throw new Error(`Версия модели ${snapshot.project}/${snapshot.model}/${snapshot.version} уже опубликована`);
    }

    // История наката только дополняется: все ключи читаются до первой записи,
    // поэтому конфликт оставляет S3 без изменений. Существующий файл с той же
    // суммой пропускается, с иной — отказ.
    const historyEntries: VersionManifestEntry[] = [];
    const historyWrites: { readonly key: string; readonly bytes: Uint8Array }[] = [];
    for (const file of snapshot.history) {
      const key = storageKeyOf(address, snapshot.version, file.path);
      const sum = sha256(file.bytes);
      const existing = await this.s3.getObject(key);
      if (existing === null) {
        historyWrites.push({ key, bytes: file.bytes });
      } else if (sha256(existing) !== sum) {
        throw new Error(`в истории наката есть файл с тем же именем, но иной суммой: ${file.path}`);
      }
      historyEntries.push({ path: file.path, key, sha256: sum, size: file.bytes.length });
    }
    for (const write of historyWrites) {
      await this.s3.putObject(write.key, write.bytes);
    }

    // Файлы Версии модели — модуль в model/<номер>/, состояние комплекта —
    // в apply-data/<номер>/; манифест перечисляет их, changeset истории
    // и упаковку — каждый с ключом от корня бакета.
    const packaging = snapshot.packaging;
    const entries: VersionManifestEntry[] = [
      ...historyEntries,
      ...snapshot.files.map((file) => {
        const key = storageKeyOf(address, snapshot.version, file.path);
        return { path: file.path, key, sha256: sha256(file.bytes), size: file.bytes.length };
      }),
      ...packagingEntries(packaging),
    ];
    for (const file of snapshot.files) {
      await this.s3.putObject(storageKeyOf(address, snapshot.version, file.path), file.bytes);
    }
    const manifest: VersionManifest = { project: snapshot.project, model: snapshot.model, version: snapshot.version, layout: 3, files: entries };
    const manifestJson = new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`);
    await this.s3.putObject(`${root}/manifest.json`, manifestJson);

    const latest: LatestVersion = { version: snapshot.version, manifestSha256: sha256(manifestJson) };
    await this.s3.putObject(`${modelRoot(snapshot.project, snapshot.model)}/${LATEST_PATH}`, new TextEncoder().encode(`${JSON.stringify(latest)}\n`));
    return { manifest, manifestSha256: latest.manifestSha256 };
  }
}

/** Записи упаковки для манифеста версии: файлы не пишутся — их записала
 *  подготовка бакета; ключ каждого — kit/<сумма>/<файл>. */
function packagingEntries(packaging: VersionPackaging): VersionManifestEntry[] {
  return packaging.entries.map((entry) => ({
    path: entry.path,
    key: packagingKeyOf(packaging, entry.path),
    sha256: entry.sha256,
    size: entry.size,
  }));
}

/** Чтение хранилища: model/latest.json и файлы Версии модели по манифесту
 *  раскладки 3 — каждый файл читается по ключу манифеста от корня бакета
 *  и сверяется контрольной суммой манифеста. */
export class S3VersioningReader implements VersioningReader {
  private readonly s3: S3ObjectStore;

  constructor(s3: S3ObjectStore) {
    this.s3 = s3;
  }

  async latestVersion(project: string, model: string): Promise<LatestVersion | null> {
    const bytes = await this.s3.getObject(`${modelRoot(project, model)}/${LATEST_PATH}`);
    return bytes === null ? null : decodeJson<LatestVersion>(bytes, 'model/latest.json');
  }

  async readVersionFiles(project: string, model: string, version: number, area: 'model' | 'kit'): Promise<readonly StoredFile[] | null> {
    const root = versionRoot(project, model, version);
    const manifestBytes = await this.s3.getObject(`${root}/manifest.json`);
    if (manifestBytes === null) {
      return null;
    }
    const manifest = decodeJson<VersionManifest>(manifestBytes, 'манифест версии');
    if (manifest.layout !== 3) {
      throw new EnvironmentError(
        `Версия модели ${project}/${model}/${version} записана прежней раскладкой ${manifest.layout ?? 'без номера'} — откройте модель заново импортом с именем проекта; прежние Версии модели доставляет мост Рабочего процесса`,
      );
    }
    const areaRoot = `${modelRoot(project, model)}/`;
    const files: StoredFile[] = [];
    for (const entry of manifest.files) {
      if (!entry.path.startsWith(`${area}/`)) {
        continue;
      }
      // Записи упаковки лежат вне адреса модели — kit/<сумма>/; читатель
      // версии их не читает: комплект базовой Версии модели собирается
      // без упаковки.
      const key = entryKeyOf(manifest, entry);
      if (!key.startsWith(areaRoot)) {
        continue;
      }
      const bytes = await this.s3.getObject(key);
      if (bytes === null || sha256(bytes) !== entry.sha256 || bytes.length !== entry.size) {
        throw new EnvironmentError(
          `файл версии не сходится с манифестом: ${project}/${model}/${version}/${entry.path}`,
        );
      }
      files.push({ path: entry.path, bytes });
    }
    return files;
  }
}

/** Чтение упаковки комплекта: kit/current.json называет действующую
 *  упаковку суммой описания kit.json; файлы упаковки сверяются по суммам
 *  описания. null — упаковка не подготовлена. */
export class S3PackagingReader implements PackagingReader {
  private readonly s3: S3ObjectStore;

  constructor(s3: S3ObjectStore) {
    this.s3 = s3;
  }

  async readCurrent(): Promise<{ readonly sha256: string; readonly description: KitPackagingDescription } | null> {
    const currentBytes = await this.s3.getObject(KIT_CURRENT_KEY);
    if (currentBytes === null) {
      return null;
    }
    const current = decodeJson<CurrentPackaging>(currentBytes, 'kit/current.json');
    if (typeof current.sha256 !== 'string' || current.sha256 === '') {
      throw new EnvironmentError('kit/current.json не называет сумму описания kit.json');
    }

    const descriptionBytes = await this.s3.getObject(`kit/${current.sha256}/kit.json`);
    const description = decodeJson<KitPackagingDescription>(descriptionBytes, 'описание упаковки kit.json');
    if (!Array.isArray(description.files) || description.files.length === 0) {
      throw new EnvironmentError('описание упаковки kit.json не перечисляет файлы');
    }
    for (const entry of description.files) {
      const fileBytes = await this.s3.getObject(`kit/${current.sha256}/${entry.path}`);
      if (fileBytes === null || sha256(fileBytes) !== entry.sha256 || fileBytes.length !== entry.size) {
        throw new EnvironmentError(
          `упаковка комплекта не сходится с описанием kit.json: пакеты драйвера не подготовлены — ${entry.path}; подготовка — mise run model-versioning-setup`,
        );
      }
    }
    return { sha256: current.sha256, description };
  }
}

/** Подготовка бакета над клиентом S3: создать, если нет; поставить правило
 *  lifecycle — тег forge-kind=draft, семь дней, — чтением перед записью. */
export class S3BucketSetup {
  private readonly s3: S3ObjectStore & Pick<BucketLifecycle, 'getLifecycle' | 'putLifecycle'>;

  constructor(s3: S3ObjectStore & Pick<BucketLifecycle, 'getLifecycle' | 'putLifecycle'>) {
    this.s3 = s3;
  }

  async ensure(): Promise<'created' | 'exists'> {
    if (await this.s3.headBucket()) {
      return 'exists';
    }
    await this.s3.createBucket();
    return 'created';
  }

  async ensureLifecycle(): Promise<'set' | 'already'> {
    const current = await this.s3.getLifecycle();
    if (current.includes('expire-drafts')) {
      return 'already';
    }
    await this.s3.putLifecycle(
      '<LifecycleConfiguration><Rule><ID>expire-drafts</ID>' +
        '<Filter><Tag><Key>forge-kind</Key><Value>draft</Value></Tag></Filter>' +
        '<Status>Enabled</Status><Expiration><Days>7</Days></Expiration>' +
        '</Rule></LifecycleConfiguration>',
    );
    return 'set';
  }
}

/** Запись упаковки в S3: файлы под суммой описания, kit/current.json —
 *  последним; та же сумма уже лежит — файлы не перезаписываются. */
export class S3PackagingWriter {
  private readonly s3: S3ObjectStore;

  constructor(s3: S3ObjectStore) {
    this.s3 = s3;
  }

  async write(packaging: KitPackaging): Promise<void> {
    const root = `kit/${packaging.sha256}`;
    const description = await this.s3.getObject(`${root}/kit.json`);
    if (description === null) {
      for (const file of packaging.files) {
        await this.s3.putObject(`${root}/${file.path}`, file.bytes);
      }
    }
    await this.s3.putObject(KIT_CURRENT_KEY, new TextEncoder().encode(`${JSON.stringify({ sha256: packaging.sha256 })}\n`));
  }
}

// Реализация хранилища по раскладке 4:
//   models/<проект>/<модель>/manifest.json                    Версия модели — пишется последним, заменяет прежний
//   models/<проект>/<модель>/apply-data/liquibase/changelogs/{root-changelog.xml, objects/<вид>/…sql}   одно дерево Liquibase без версий
//   models/<проект>/<модель>/apply-data/opensearch/v1/{<индекс>.json, mapping/<индекс>.json}            индексы по версии прото
//   models/<проект>/<модель>/model/{buf.yaml, proto/**, vendor/**}   модуль модели без папки версии
//   models/<проект>/<модель>/changes/<идентификатор>/{files.json, model/**, apply-data/**}
//   kit/current.json, kit/<сумма описания>/{kit.json, README.md, apply.sh, liquibase_libs/**}   упаковка — вне модели
// Черновик — зеркало: прежний перечень даёт исчезнувшие файлы, новый
// перечень замыкает запись. Публикация пишет новые changeset дерева
// Liquibase — чтением каждого ключа до записи: та же сумма — пропуск,
// иная — отказ до всякой записи, — затем корневой changelog, Index JSON
// и дополнения mapping на их места, затем модуль в model/ с удалением
// исчезнувших по прежнему манифесту, последним — манифест в корень адреса
// (layout: 4, каждая запись — путь от корня бакета, одно имя на файл).
// model/latest.json не пишется. Упаковку публикация не пишет: её записывает
// подготовка бакета, читатель S3PackagingReader сверяет файлы по суммам
// описания kit.json. Прежние раскладки не читаются и не переносятся.

import { createHash } from 'node:crypto';
import { EnvironmentError } from '../../shared/index.ts';
import {
  LAYOUT,
  PROTO_VERSION,
  kitPathOf,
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
import type { PackagingReader, VersioningReader } from '../application/contracts.ts';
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

const MANIFEST_KEY = 'manifest.json';
const KIT_CURRENT_KEY = 'kit/current.json';

function modelRoot(project: string, model: string): string {
  return `models/${project}/${model}`;
}

function changeRoot(project: string, model: string, changeId: string): string {
  return `${modelRoot(project, model)}/changes/${changeId}`;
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

    // Прежний манифест — что считать действующей Версией модели: его записи
    // model/ дают исчезнувшие файлы модуля; сам манифест перезаписывается
    // последним.
    const previousManifestBytes = await this.s3.getObject(`${address.root}/${MANIFEST_KEY}`);
    const previousManifest = previousManifestBytes === null ? null : decodeJson<VersionManifest>(previousManifestBytes, 'манифест модели');

    // Дерево Liquibase только дополняется: все ключи читаются до первой
    // записи, поэтому конфликт оставляет S3 без изменений. Существующий
    // файл с той же суммой пропускается, с иной — отказ.
    const historyEntries: VersionManifestEntry[] = [];
    const historyWrites: { readonly key: string; readonly bytes: Uint8Array }[] = [];
    for (const file of snapshot.history) {
      const key = storageKeyOf(address, file.path);
      const sum = sha256(file.bytes);
      const existing = await this.s3.getObject(key);
      if (existing === null) {
        historyWrites.push({ key, bytes: file.bytes });
      } else if (sha256(existing) !== sum) {
        throw new Error(`в истории наката есть файл с тем же именем, но иной суммой: ${file.path}`);
      }
      historyEntries.push({ path: key, sha256: sum, size: file.bytes.length });
    }
    for (const write of historyWrites) {
      await this.s3.putObject(write.key, write.bytes);
    }

    // Корневой changelog, Index JSON и дополнения mapping — на их места;
    // модуль модели — в model/: записываются файлы модуля рабочего каталога
    // и удаляются исчезнувшие — записи model/ прежнего манифеста, которых
    // нет в новом. Запись манифеста — путь от корня бакета.
    const fileEntries: VersionManifestEntry[] = snapshot.files.map((file) => {
      const key = storageKeyOf(address, file.path);
      return { path: key, sha256: sha256(file.bytes), size: file.bytes.length };
    });
    for (const file of snapshot.files) {
      await this.s3.putObject(storageKeyOf(address, file.path), file.bytes);
    }
    if (previousManifest !== null) {
      const kept = new Set(fileEntries.map((entry) => entry.path));
      const modulePrefix = `${address.root}/model/`;
      for (const entry of previousManifest.files) {
        if (!entry.path.startsWith(modulePrefix)) continue;
        if (kept.has(entry.path)) continue;
        await this.s3.deleteObject(entry.path);
      }
    }

    // Манифест — последним в корень адреса: перечисляет модуль, дерево
    // Liquibase, индексы и упаковку путями от корня бакета; себя не
    // перечисляет.
    const manifest: VersionManifest = {
      project: snapshot.project,
      model: snapshot.model,
      version: PROTO_VERSION,
      layout: LAYOUT,
      files: [...historyEntries, ...fileEntries, ...packagingEntries(snapshot.packaging)],
    };
    const manifestJson = new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`);
    await this.s3.putObject(`${address.root}/${MANIFEST_KEY}`, manifestJson);
    return { manifest, manifestSha256: sha256(manifestJson) };
  }
}

/** Записи упаковки для манифеста: файлы не пишутся — их записала подготовка
 *  бакета; путь каждого — kit/<сумма>/<файл> от корня бакета. */
function packagingEntries(packaging: VersionPackaging): VersionManifestEntry[] {
  return packaging.entries.map((entry) => ({
    path: packagingKeyOf(packaging, entry.path),
    sha256: entry.sha256,
    size: entry.size,
  }));
}

/** Чтение хранилища: манифест в корне адреса модели и файлы Версии модели
 *  по областям — каждый файл читается по пути манифеста от корня бакета
 *  и сверяется контрольной суммой манифеста. Иная раскладка — отказ. */
export class S3VersioningReader implements VersioningReader {
  private readonly s3: S3ObjectStore;

  constructor(s3: S3ObjectStore) {
    this.s3 = s3;
  }

  async readManifest(project: string, model: string): Promise<PublishedVersion | null> {
    const bytes = await this.s3.getObject(`${modelRoot(project, model)}/${MANIFEST_KEY}`);
    if (bytes === null) {
      return null;
    }
    const manifest = decodeJson<VersionManifest>(bytes, 'манифест модели');
    if (manifest.layout !== LAYOUT) {
      throw new EnvironmentError(
        `манифест модели ${project}/${model} называет неподерживаемую раскладку ${manifest.layout ?? 'без номера'} — обновите Рабочий процесс; модель прежней раскладки открывается как новая`,
      );
    }
    return { manifest, manifestSha256: sha256(bytes) };
  }

  async readAreaFiles(project: string, model: string, area: 'model' | 'kit'): Promise<readonly StoredFile[] | null> {
    const current = await this.readManifest(project, model);
    if (current === null) {
      return null;
    }
    const address = ModelAddress.from(project, model);
    const files: StoredFile[] = [];
    for (const entry of current.manifest.files) {
      // Записи упаковки лежат вне адреса модели — kit/<сумма>/; читатель
      // областей их не читает: комплект базовой Версии модели собирается
      // без упаковки. Записи вне правила раскладки — прежних раскладок
      // или посторонние — тоже не читаются.
      if (!entry.path.startsWith(`${address.root}/`)) {
        continue;
      }
      let kitPath: string;
      try {
        kitPath = kitPathOf(address, entry.path);
      } catch {
        continue;
      }
      if (!kitPath.startsWith(`${area}/`)) {
        continue;
      }
      const bytes = await this.s3.getObject(entry.path);
      if (bytes === null || sha256(bytes) !== entry.sha256 || bytes.length !== entry.size) {
        throw new EnvironmentError(
          `файл Версии модели не сходится с манифестом: ${project}/${model}/${entry.path}`,
        );
      }
      files.push({ path: kitPath, bytes });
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

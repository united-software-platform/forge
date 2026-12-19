// Домен операции «Версионирование»: имя модели и его правило, идентификатор
// Изменения модели, номер Версии модели, манифест версии, ссылка и контракт
// записи хранилища. Хранилище хранит Модель данных и Данные наката: черновик
// Изменения модели — зеркало рабочего каталога, Версия модели — модуль модели
// и комплект Данных наката, замкнутый манифестом версии. Адрес модели — три
// области: apply-data/ — история наката только дописывается и состояние
// на Версию модели, model/ — Версии модели, changes/ — черновики. Changeset
// комплекта живут в истории наката модели — накопительной области вне
// Версии модели; соответствие пути файла в материале и ключа от корня
// бакета задаёт раскладка манифеста версии.

/** Имя модели — один сегмент: строчные латинские буквы, цифры и дефисы,
 *  начинается и заканчивается буквой или цифрой; сегмент ключа S3. */
export class ModelName {
  readonly value: string;

  private constructor(value: string) {
    this.value = value;
  }

  static from(value: string): ModelName {
    if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(value)) {
      throw new Error(
        `имя модели — один сегмент строчных латинских букв, цифр и дефисов, начинающийся и заканчивающийся буквой или цифрой: «${value}»`,
      );
    }
    return new ModelName(value);
  }
}

/** Имя проекта-потребителя — тот же сегмент, что имя модели; над моделью
 *  в адресе S3: models/<проект>/<модель>/. */
export class ProjectName {
  readonly value: string;

  private constructor(value: string) {
    this.value = value;
  }

  static from(value: string): ProjectName {
    if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(value)) {
      throw new Error(
        `имя проекта — один сегмент строчных латинских букв, цифр и дефисов, начинающийся и заканчивающийся буквой или цифрой: «${value}»`,
      );
    }
    return new ProjectName(value);
  }
}

/** Адрес модели в S3: models/<проект>/<модель>/ — внутри три области:
 *  Данные наката, Модель данных с Версиями модели, черновики Изменений
 *  модели. Проект и модель проверяются своими правилами. */
export class ModelAddress {
  readonly project: string;
  readonly model: string;
  /** Корень области модели относительно бакета: models/<проект>/<модель>. */
  readonly root: string;

  private constructor(project: string, model: string) {
    this.project = project;
    this.model = model;
    this.root = `models/${project}/${model}`;
  }

  static from(project: string, model: string): ModelAddress {
    return new ModelAddress(ProjectName.from(project).value, ModelName.from(model).value);
  }
}

/** Идентификатор Изменения модели: сегмент ключа S3 и имя рабочего каталога
 *  запуска — строчные латинские буквы, цифры и дефисы, до 64 знаков. */
export class ChangeId {
  readonly value: string;

  private constructor(value: string) {
    this.value = value;
  }

  static from(value: string): ChangeId {
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(value)) {
      throw new Error(
        `идентификатор Изменения модели — строчные латинские буквы, цифры и дефисы, до 64 знаков: «${value}»`,
      );
    }
    return new ChangeId(value);
  }
}

/** Номер Версии модели: целое с единицы; следующий — на единицу больше
 *  последнего опубликованного, у первой версии — 1. */
export class VersionNumber {
  readonly value: number;

  private constructor(value: number) {
    this.value = value;
  }

  static from(value: number): VersionNumber {
    if (!Number.isInteger(value) || value < 1) {
      throw new Error(`номер Версии модели — целое, с единицы: «${value}»`);
    }
    return new VersionNumber(value);
  }

  static next(previous: VersionNumber | null): VersionNumber {
    return previous === null ? VersionNumber.from(1) : VersionNumber.from(previous.value + 1);
  }
}

/** Запись манифеста версии: путь файла Версии модели, ключ — от корня
 *  бакета в раскладке 3, в области модели в раскладке 2 — контрольная
 *  сумма SHA-256 и размер. */
export interface VersionManifestEntry {
  readonly path: string;
  readonly key?: string;
  readonly sha256: string;
  readonly size: number;
}

/** Манифест версии: файлы model/ и kit/ с путями, ключами, суммами и
 *  размерами; замыкает публикацию и сам себя не перечисляет. Поле layout
 *  называет раскладку: 3 — три области и ключи от корня бакета; 2 — прежняя,
 *  ключи в области модели; отсутствие поля — прежняя, комплект целиком
 *  в области версии. */
export interface VersionManifest {
  readonly project: string;
  readonly model: string;
  readonly version: number;
  readonly layout?: number;
  readonly files: readonly VersionManifestEntry[];
}

/** Ссылка на Версию модели: проект, имя модели, номер и контрольная сумма
 *  манифеста версии. Прав доступа к хранилищу ссылка не несёт. */
export interface Reference {
  readonly project: string;
  readonly model: string;
  readonly version: number;
  readonly sha256: string;
}

/** Файл хранилища: путь области и содержимое байт. */
export interface StoredFile {
  readonly path: string;
  readonly bytes: Uint8Array;
}

/** Опубликованная версия: манифест версии и контрольная сумма его байт. */
export interface PublishedVersion {
  readonly manifest: VersionManifest;
  readonly manifestSha256: string;
}

/** Черновик Изменения модели в хранилище: модуль модели — с префиксом
 *  model/ — и Данные наката — с префиксом apply-data/ — из рабочего
 *  каталога запуска. */
export interface DraftSnapshot {
  readonly project: string;
  readonly model: string;
  readonly changeId: string;
  readonly files: readonly StoredFile[];
}

/** Упаковка комплекта Версии модели: файлы записаны подготовкой бакета
 *  под суммой описания kit.json, публикация их не пишет — манифест версии
 *  перечисляет их ключами kit/<сумма>/<файл>. */
export interface VersionPackaging {
  /** Сумма описания kit.json — имя каталога упаковки. */
  readonly sha256: string;
  /** Записи упаковки: путь в материале kit/<файл>, сумма и размер. */
  readonly entries: readonly { readonly path: string; readonly sha256: string; readonly size: number }[];
}

/** Версия модели для публикации: история — changeset комплекта с путями
 *  kit/changelogs/objects/**, файлы — прочий материал Версии модели:
 *  модуль модели, Index JSON, дополнения mapping и манифест комплекта;
 *  упаковка — записи каталога kit/<сумма>/ без записи файлов. */
export interface VersionSnapshot {
  readonly project: string;
  readonly model: string;
  readonly version: number;
  readonly history: readonly StoredFile[];
  readonly files: readonly StoredFile[];
  readonly packaging: VersionPackaging;
}

/** Контракт записи хранилища: запись черновика — зеркало: файлы, исчезнувшие
 *  из перечня, удаляются, перечень последней записи замыкает её; публикация
 *  пишет историю наката, затем файлы Версии модели, затем манифест версии
 *  в model/<номер>/, затем model/latest.json; упаковку публикация не пишет —
 *  её записывает подготовка бакета, манифест версии перечисляет упаковку
 *  ключами. История только дополняется: существующий файл с той же
 *  суммой пропускается, с иной — отказ до всякой записи. Опубликованная
 *  Версия модели больше не меняется [CLAR-003]. */
export interface ModelStorage {
  recordDraft(snapshot: DraftSnapshot): Promise<void>;
  publishVersion(snapshot: VersionSnapshot): Promise<PublishedVersion>;
}

/** Публикация требует модуль модели: buf.yaml и файл модели по адресу
 *  пространства имён записи — proto/<проект>/<модель>/v1/<модель>.proto
 *  (дефисы имён — подчёркиваниями). Нет — имя отсутствующей части, всё
 *  на месте — undefined. */
export function missingPublishPart(project: string, model: string, moduleModelPaths: readonly string[]): string | undefined {
  if (!moduleModelPaths.includes('buf.yaml')) {
    return 'модуля модели — buf.yaml';
  }
  const segment = (value: string) => value.replace(/-/g, '_');
  const modelFile = `proto/${segment(project)}/${segment(model)}/v1/${segment(model)}.proto`;
  if (!moduleModelPaths.includes(modelFile)) {
    return `модуля модели — ${modelFile}`;
  }
  return undefined;
}

/** Ссылка из опубликованной версии. */
export function referenceOf(published: PublishedVersion): Reference {
  return {
    project: published.manifest.project,
    model: published.manifest.model,
    version: published.manifest.version,
    sha256: published.manifestSha256,
  };
}

/** Ключ файла Версии модели — от корня бакета, по таблице соответствия
 *  раскладки 3: модуль модели — в model/<номер>/, changeset комплекта —
 *  в историю наката apply-data/changelogs/objects/, корневой changelog,
 *  Index JSON, дополнения mapping и манифест комплекта — в состояние
 *  apply-data/<номер>/. Путь вне раскладки — ошибка. */
export function storageKeyOf(address: ModelAddress, version: number, path: string): string {
  if (path.startsWith('model/')) {
    return `${address.root}/model/${version}/${path.slice('model/'.length)}`;
  }
  if (path.startsWith('kit/changelogs/objects/')) {
    return `${address.root}/apply-data/changelogs/objects/${path.slice('kit/changelogs/objects/'.length)}`;
  }
  if (path === 'kit/changelogs/root-changelog.xml') {
    return `${address.root}/apply-data/${version}/changelogs/root-changelog.xml`;
  }
  if (path.startsWith('kit/opensearch/')) {
    return `${address.root}/apply-data/${version}/opensearch/${path.slice('kit/opensearch/'.length)}`;
  }
  if (path.startsWith('kit/opensearch-mapping/')) {
    return `${address.root}/apply-data/${version}/opensearch-mapping/${path.slice('kit/opensearch-mapping/'.length)}`;
  }
  if (path === 'kit/manifest.json') {
    return `${address.root}/apply-data/${version}/kit-manifest.json`;
  }
  throw new Error(`путь файла Версии модели не входит в раскладку хранения: «${path}»`);
}

/** Ключ файла упаковки — от корня бакета: kit/<сумма описания>/<файл>. */
export function packagingKeyOf(packaging: VersionPackaging, path: string): string {
  return `kit/${packaging.sha256}/${path.slice('kit/'.length)}`;
}

/** Ключ записи манифеста версии — по раскладке манифеста: раскладка 3 —
 *  ключ записи от корня бакета, как записан; раскладка 2 — ключ записи
 *  в области модели; иная раскладка — отказ. Читатель прежних раскладок —
 *  мост Рабочего процесса. */
export function entryKeyOf(manifest: VersionManifest, entry: VersionManifestEntry): string {
  if (manifest.layout === 3) {
    if (typeof entry.key !== 'string' || entry.key === '') {
      throw new Error(`запись манифеста версии раскладки 3 без ключа: «${entry.path}»`);
    }
    return entry.key;
  }
  if (manifest.layout === 2) {
    if (typeof entry.key !== 'string' || entry.key === '') {
      throw new Error(`запись манифеста версии раскладки 2 без ключа: «${entry.path}»`);
    }
    return entry.key;
  }
  throw new Error(`манифест версии ${manifest.model}/${manifest.version} называет неподерживаемую раскладку: ${manifest.layout}`);
}

/** Путь внутри корня forge: непустой, без сегмента «..», абсолютный — только
 *  под корнем; относительный без «..» из корня не выходит. Правило то же,
 *  что у операции «Инструмент»: карта зависимостей запрещает импорт. */
export function insideForge(value: string, root: string): boolean {
  if (value === '') {
    return false;
  }
  if (value.split(/[\\/]/).includes('..')) {
    return false;
  }
  if (value.startsWith('/')) {
    return value === root || value.startsWith(`${root}/`);
  }
  return true;
}

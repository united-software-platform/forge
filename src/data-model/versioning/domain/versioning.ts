// Домен операции «Версионирование»: имя модели и его правило, идентификатор
// Изменения модели, манифест раскладки 4, ссылка и контракт записи хранилища.
// Хранилище хранит Модель данных и Данные наката: черновик Изменения модели —
// зеркало рабочего каталога, Версия модели — модуль модели и Данные наката,
// замкнутые манифестом в корне адреса модели. Адрес модели — три области:
// apply-data/liquibase/ — одно дерево Liquibase без версий, отражающее
// состояние базы данных; apply-data/opensearch/v1/ — индексы по версии прото;
// model/ — модуль модели без папки версии. Номеров Версий модели нет:
// Версия модели отождествляется суммой манифеста. Соответствие пути файла
// в комплекте и пути от корня бакета задаёт правило раскладки — прямое
// storageKeyOf и обратное kitPathOf.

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
 *  Данные наката, модуль модели и черновики Изменений модели; манифест —
 *  в корне адреса. Проект и модель проверяются своими правилами. */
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

/** Версия прото и индексов: сегмент пути proto/<проект>/<модель>/v1/ и
 *  apply-data/opensearch/v1/; в манифесте и ссылке — строкой. */
export const PROTO_VERSION = 'v1';

/** Запись манифеста: путь файла от корня бакета — одно имя на файл,
 *  контрольная сумма SHA-256 и размер. */
export interface VersionManifestEntry {
  readonly path: string;
  readonly sha256: string;
  readonly size: number;
}

/** Манифест Версии модели — один на модель, в корне адреса: перечисляет
 *  модуль модели, дерево Liquibase, индексы и дополнения mapping, файлы
 *  упаковки путями от корня бакета; называет проект, модель, версию прото
 *  полем version и раскладку полем layout; себя не перечисляет; пишется
 *  последним и заменяет прежний. Его сумма отождествляет Версию модели. */
export interface VersionManifest {
  readonly project: string;
  readonly model: string;
  readonly version: string;
  readonly layout: number;
  readonly files: readonly VersionManifestEntry[];
}

/** Раскладка этого изменения: манифест в корне адреса модели. */
export const LAYOUT = 4;

/** Ссылка на Версию модели: проект, имя модели, версия прото и контрольная
 *  сумма манифеста. Прав доступа к хранилищу ссылка не несёт. */
export interface Reference {
  readonly project: string;
  readonly model: string;
  readonly version: string;
  readonly sha256: string;
}

/** Файл хранилища: путь области и содержимое байт. */
export interface StoredFile {
  readonly path: string;
  readonly bytes: Uint8Array;
}

/** Опубликованная версия: манифест Версии модели и контрольная сумма
 *  его байт — ею Версия модели отождествляется. */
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
 *  под суммой описания kit.json, публикация их не пишет — манифест
 *  перечисляет их путями kit/<сумма>/<файл>. */
export interface VersionPackaging {
  /** Сумма описания kit.json — имя каталога упаковки. */
  readonly sha256: string;
  /** Записи упаковки: путь в материале kit/<файл>, сумма и размер. */
  readonly entries: readonly { readonly path: string; readonly sha256: string; readonly size: number }[];
}

/** Версия модели для публикации: история — changeset комплекта с путями
 *  kit/changelogs/objects/**; файлы — прочий материал Версии модели:
 *  модуль модели, корневой changelog, Index JSON и дополнения mapping;
 *  упаковка — записи каталога kit/<сумма>/ без записи файлов. Манифест
 *  комплекта не строится: его собирает мост при доставке. */
export interface VersionSnapshot {
  readonly project: string;
  readonly model: string;
  readonly history: readonly StoredFile[];
  readonly files: readonly StoredFile[];
  readonly packaging: VersionPackaging;
}

/** Контракт записи хранилища: запись черновика — зеркало: файлы, исчезнувшие
 *  из перечня, удаляются, перечень последней записи замыкает её; публикация
 *  пишет дерево Liquibase, индексы, модуль модели, затем манифест в корень
 *  адреса модели — он заменяет прежний и замыкает публикацию. Упаковку
 *  публикация не пишет — её записывает подготовка бакета, манифест
 *  перечисляет упаковку путями. Дерево Liquibase только дополняется:
 *  существующий changeset с той же суммой пропускается, с иной — отказ
 *  до всякой записи. Опубликованная Версия модели больше не меняется
 *  [CLAR-003]. */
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
  const modelFile = `proto/${segment(project)}/${segment(model)}/${PROTO_VERSION}/${segment(model)}.proto`;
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

/** Ключ файла Версии модели — от корня бакета, по правилу раскладки:
 *  модуль модели — в model/ без папки версии, changeset и корневой
 *  changelog — в одно дерево apply-data/liquibase/changelogs/, Index JSON —
 *  в apply-data/opensearch/v1/, дополнения mapping — в
 *  apply-data/opensearch/v1/mapping/. Путь вне правила — ошибка. */
export function storageKeyOf(address: ModelAddress, path: string): string {
  if (path.startsWith('model/')) {
    return `${address.root}/model/${path.slice('model/'.length)}`;
  }
  if (path.startsWith('kit/changelogs/')) {
    return `${address.root}/apply-data/liquibase/changelogs/${path.slice('kit/changelogs/'.length)}`;
  }
  if (path.startsWith('kit/opensearch/')) {
    return `${address.root}/apply-data/opensearch/${PROTO_VERSION}/${path.slice('kit/opensearch/'.length)}`;
  }
  if (path.startsWith('kit/opensearch-mapping/')) {
    return `${address.root}/apply-data/opensearch/${PROTO_VERSION}/mapping/${path.slice('kit/opensearch-mapping/'.length)}`;
  }
  throw new Error(`путь файла Версии модели не входит в раскладку хранения: «${path}»`);
}

/** Обратное правило раскладки — путь в комплекте у потребителя из ключа
 *  от корня бакета: модуль модели — в model/, дерево Liquibase — в
 *  kit/changelogs/, индексы — в kit/opensearch/, дополнения mapping — в
 *  kit/opensearch-mapping/, файлы упаковки kit/<сумма>/ — в kit/.
 *  Им же открытый рабочий каталог собирает base/kit/. Путь вне правила —
 *  ошибка. */
export function kitPathOf(address: ModelAddress, key: string): string {
  const modelPrefix = `${address.root}/model/`;
  if (key.startsWith(modelPrefix)) {
    return `model/${key.slice(modelPrefix.length)}`;
  }
  const changelogsPrefix = `${address.root}/apply-data/liquibase/changelogs/`;
  if (key.startsWith(changelogsPrefix)) {
    return `kit/changelogs/${key.slice(changelogsPrefix.length)}`;
  }
  const mappingPrefix = `${address.root}/apply-data/opensearch/${PROTO_VERSION}/mapping/`;
  if (key.startsWith(mappingPrefix)) {
    return `kit/opensearch-mapping/${key.slice(mappingPrefix.length)}`;
  }
  const opensearchPrefix = `${address.root}/apply-data/opensearch/${PROTO_VERSION}/`;
  if (key.startsWith(opensearchPrefix)) {
    return `kit/opensearch/${key.slice(opensearchPrefix.length)}`;
  }
  if (key.startsWith('kit/')) {
    const rest = key.slice('kit/'.length);
    const slash = rest.indexOf('/');
    if (slash > 0) {
      return `kit/${rest.slice(slash + 1)}`;
    }
  }
  throw new Error(`путь манифеста не входит в правило раскладки: «${key}»`);
}

/** Ключ файла упаковки — от корня бакета: kit/<сумма описания>/<файл>. */
export function packagingKeyOf(packaging: VersionPackaging, path: string): string {
  return `kit/${packaging.sha256}/${path.slice('kit/'.length)}`;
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

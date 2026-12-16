// Домен операции «Версионирование»: имя модели и его правило, идентификатор
// Изменения модели, номер Версии модели, манифест версии, ссылка и контракт
// записи хранилища. Хранилище хранит Модель данных и Данные наката: черновик
// Изменения модели — зеркало рабочего каталога, Версия модели — модуль модели
// и комплект Данных наката, замкнутый манифестом версии. Changeset комплекта
// живут в истории наката модели — накопительной области вне Версии модели;
// соответствие пути файла в материале и ключа в области модели задаёт
// раскладка манифеста версии.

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

/** Запись манифеста версии: путь файла Версии модели, ключ в области модели
 *  (раскладка 2), контрольная сумма SHA-256 и размер. */
export interface VersionManifestEntry {
  readonly path: string;
  readonly key?: string;
  readonly sha256: string;
  readonly size: number;
}

/** Манифест версии: файлы model/ и kit/ с путями, ключами, суммами и
 *  размерами; замыкает публикацию и сам себя не перечисляет. Поле layout
 *  называет раскладку: 2 — с историей наката; отсутствие поля — прежняя
 *  раскладка, комплект целиком в области версии. */
export interface VersionManifest {
  readonly model: string;
  readonly version: number;
  readonly layout?: number;
  readonly files: readonly VersionManifestEntry[];
}

/** Ссылка на Версию модели: имя модели, номер и контрольная сумма манифеста
 *  версии. Прав доступа к хранилищу ссылка не несёт. */
export interface Reference {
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
  readonly model: string;
  readonly changeId: string;
  readonly files: readonly StoredFile[];
}

/** Версия модели для публикации: история — changeset комплекта с путями
 *  kit/changelogs/objects/**, файлы — прочий материал Версии модели:
 *  модуль модели, Index JSON, дополнения mapping и упаковку комплекта. */
export interface VersionSnapshot {
  readonly model: string;
  readonly version: number;
  readonly history: readonly StoredFile[];
  readonly files: readonly StoredFile[];
}

/** Контракт записи хранилища: запись черновика — зеркало: файлы, исчезнувшие
 *  из перечня, удаляются, перечень последней записи замыкает её; публикация
 *  пишет историю наката, затем файлы Версии модели, затем манифест версии,
 *  затем latest.json. История только дополняется: существующий файл с той же
 *  суммой пропускается, с иной — отказ до всякой записи. Опубликованная
 *  Версия модели больше не меняется [CLAR-003]. */
export interface ModelStorage {
  recordDraft(snapshot: DraftSnapshot): Promise<void>;
  publishVersion(snapshot: VersionSnapshot): Promise<PublishedVersion>;
}

/** Публикация требует модуль модели: buf.yaml и proto/<пакет>/model.proto.
 *  Нет — имя отсутствующей части, всё на месте — undefined. */
export function missingPublishPart(moduleModelPaths: readonly string[]): string | undefined {
  if (!moduleModelPaths.includes('buf.yaml')) {
    return 'модуля модели — buf.yaml';
  }
  if (!moduleModelPaths.some((path) => /^proto\/(.*\/)?model\.proto$/.test(path))) {
    return 'модуля модели — proto/<пакет>/model.proto';
  }
  return undefined;
}

/** Ссылка из опубликованной версии. */
export function referenceOf(published: PublishedVersion): Reference {
  return {
    model: published.manifest.model,
    version: published.manifest.version,
    sha256: published.manifestSha256,
  };
}

/** Ключ файла Версии модели в области модели — по таблице соответствия
 *  раскладки 2: changeset комплекта — в историю наката changelog/objects/,
 *  модуль модели, Index JSON, дополнения mapping и упаковка комплекта —
 *  в область Версии модели versions/<номер>/. Ключ относителен к корню
 *  models/<модель>/. Путь вне раскладки — ошибка. */
export function storageKeyOf(version: number, path: string): string {
  if (path.startsWith('model/')) {
    return `versions/${version}/${path}`;
  }
  if (path.startsWith('kit/changelogs/objects/')) {
    return `changelog/objects/${path.slice('kit/changelogs/objects/'.length)}`;
  }
  if (path.startsWith('kit/opensearch/')) {
    return `versions/${version}/opensearch/${path.slice('kit/opensearch/'.length)}`;
  }
  if (path.startsWith('kit/opensearch-mapping/')) {
    return `versions/${version}/opensearch-mapping/${path.slice('kit/opensearch-mapping/'.length)}`;
  }
  if (path.startsWith('kit/')) {
    return `versions/${version}/${path}`;
  }
  throw new Error(`путь файла Версии модели не входит в раскладку хранения: «${path}»`);
}

/** Ключ записи манифеста версии в области модели — по раскладке манифеста:
 *  раскладка 2 — ключ записи; поля нет — прежняя раскладка, номер версии
 *  и путь; иная раскладка — отказ. Ключ относителен к models/<модель>/. */
export function entryKeyOf(manifest: VersionManifest, entry: VersionManifestEntry): string {
  if (manifest.layout === undefined) {
    return `versions/${manifest.version}/${entry.path}`;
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

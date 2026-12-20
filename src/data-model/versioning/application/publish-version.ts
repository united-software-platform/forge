// Сценарий «Опубликовать Изменение модели»: модуль модели рабочего каталога
// со всеми пакетами проекта и данные комплекта — сборкой данных «Наката» —
// записываются как новая Версия модели проекта: changeset — в дерево
// Liquibase, корневой changelog, Index JSON и дополнения mapping — на их
// места, модуль — в model/, манифест — последним в корень адреса проекта,
// заменяя прежний. Вторая модель проекта публикуется как изменённое
// Изменение: комплект собирается с базовым комплектом проекта. Упаковку
// сценарий не собирает — берёт действующую из S3 чтением kit/current.json
// и вписывает её записи в манифест версии; манифест комплекта не строится —
// его собирает мост при доставке. Предохранитель — суммы манифеста проекта:
// изменённому Изменению модели отказ, когда сумма манифеста в S3 отличается
// от записанной при открытии; новому — когда манифест в S3 появился.
// Повторная публикация того же Изменения модели возвращает прежнюю ссылку,
// пока сумма манифеста в S3 равна записанной при публикации [CLAR-008].

import type {
  KitDataExport,
  PackagingReader,
  VersioningReader,
  WorkingCopies,
  WorkingCopyRecord,
  WorkingFilesSource,
} from './contracts.ts';
import type { ModelStorage, Reference, StoredFile } from '../domain/versioning.ts';
import { ModelAddress, PROTO_VERSION, referenceOf, missingPublishPart } from '../domain/versioning.ts';

export interface PublishVersionInput {
  readonly workDir: string;
}

export type PublishVersionOutput =
  | { readonly status: 'published'; readonly project: string; readonly model?: string; readonly version: string; readonly reference: Reference }
  | { readonly status: 'refused'; readonly reason: string };

export interface PublishVersionDeps {
  readonly storage: ModelStorage;
  readonly reader: VersioningReader;
  readonly workingCopies: WorkingCopies;
  readonly filesSource: WorkingFilesSource;
  /** Фабрика сборки данных комплекта — по фактическому рабочему каталогу:
   *  импорт создаёт каталог внутри сценария. */
  readonly kitDataExport: (workDir: string) => KitDataExport;
  /** Чтение действующей упаковки комплекта из S3. */
  readonly packaging: PackagingReader;
  /** Сумма байтов для сверки манифеста — криптография живёт
   *  в Инфраструктуре, Приложение берёт её портом. */
  readonly sha256: (bytes: Uint8Array) => string;
}

export class PublishVersionUseCase {
  private readonly deps: PublishVersionDeps;

  constructor(deps: PublishVersionDeps) {
    this.deps = deps;
  }

  async execute(input: PublishVersionInput): Promise<PublishVersionOutput> {
    const record: WorkingCopyRecord | null = await this.deps.workingCopies.record(input.workDir);
    if (record === null) {
      return { status: 'refused', reason: `в рабочем каталоге нет записи: ${input.workDir}` };
    }

    const current = await this.deps.reader.readManifest(record.project);

    // Уже опубликовано этим Изменением модели — прежняя ссылка без записи:
    // сумма манифеста в S3 равна записанной при публикации.
    if (record.publishedManifestSha256 !== undefined) {
      if (current === null || current.manifestSha256 !== record.publishedManifestSha256) {
        return {
          status: 'refused',
          reason:
            'после публикации этого Изменения модели Версия модели в S3 изменилась — откройте Изменение модели заново',
        };
      }
      return {
        status: 'published',
        project: record.project,
        ...(record.model === undefined ? {} : { model: record.model }),
        version: PROTO_VERSION,
        reference: { project: record.project, version: PROTO_VERSION, sha256: record.publishedManifestSha256 },
      };
    }

    const address = ModelAddress.from(record.project);

    // Модуль модели рабочего каталога — в model/; файл модели записи —
    // по адресу пространства имён проекта, файлы под proto/ — в нём же.
    const moduleFiles = await this.deps.filesSource.moduleModelFiles(input.workDir);
    const missing = missingPublishPart(record.project, record.model, moduleFiles.map((file) => file.path));
    if (missing !== undefined) {
      return { status: 'refused', reason: missing };
    }

    // Предохранитель по суммам манифеста проекта: изменённому Изменению
    // модели — отказ, когда действующая Версия модели изменилась с момента
    // открытия (дополнения выведены против прежней, комплект собрался бы
    // неполным); новому — когда проект уже опубликован.
    if (record.baseManifestSha256 !== undefined) {
      if (current === null || current.manifestSha256 !== record.baseManifestSha256) {
        const actual = current === null ? 'манифеста в S3 нет' : `иная сумма манифеста ${current.manifestSha256}`;
        return {
          status: 'refused',
          reason:
            `базовая Версия модели не последняя: записана сумма манифеста ${record.baseManifestSha256}, а ${actual}; ` +
            'дополнения выведены против прежней базовой Версии модели, откройте Изменение модели заново',
        };
      }
    } else if (current !== null) {
      return {
        status: 'refused',
        reason: `проект уже опубликован: манифест в корне адреса ${address.root} с суммой ${current.manifestSha256}; новое Изменение модели открывайте против действующей Версии модели`,
      };
    }

    // Данные комплекта — сборкой данных «Наката» без упаковки: локальные
    // пакеты драйвера публикации не нужны. Изменённое Изменение модели
    // собирает накопительные данные: базовый комплект из base/kit/ переходит
    // в них на прежних путях. Упаковка — действующая из S3; не подготовлена —
    // ошибка окружения с подсказкой (код 2).
    const kitOutput = await this.deps.kitDataExport(input.workDir).execute({
      ...(record.baseManifestSha256 === undefined ? {} : { expectsBaseKit: true }),
    });
    if (kitOutput.status === 'incomplete') {
      return { status: 'refused', reason: `Данные наката неполны: нет ${kitOutput.missing}` };
    }
    const packaging = await this.deps.packaging.readCurrent();
    if (packaging === null) {
      throw new Error('упаковка комплекта не подготовлена: в S3 нет kit/current.json; подготовка — mise run model-versioning-setup');
    }

    const kitFiles: StoredFile[] = kitOutput.files.map((file) => ({ path: `kit/${file.path}`, bytes: file.bytes }));
    const published = await this.deps.storage.publishVersion({
      project: record.project,
      history: kitFiles.filter((file) => file.path.startsWith('kit/changelogs/objects/')),
      files: [
        ...moduleFiles.map((file) => ({ path: `model/${file.path}`, bytes: file.bytes })),
        ...kitFiles.filter((file) => !file.path.startsWith('kit/changelogs/objects/')),
      ],
      packaging: {
        sha256: packaging.sha256,
        entries: packaging.description.files.map((file) => ({ path: `kit/${file.path}`, sha256: file.sha256, size: file.size })),
      },
    });
    await this.deps.workingCopies.markPublished(input.workDir, published.manifestSha256);

    return {
      status: 'published',
      project: record.project,
      ...(record.model === undefined ? {} : { model: record.model }),
      version: PROTO_VERSION,
      reference: referenceOf(published),
    };
  }
}

// Сценарий «Опубликовать Изменение модели»: модуль модели рабочего каталога
// и данные комплекта — сборкой данных «Наката» — записываются как новая
// Версия модели; упаковку сценарий не собирает — берёт действующую из S3
// чтением kit/current.json и вписывает её записи в манифест комплекта
// Версии модели. Номер — следующий за последним опубликованным. Повторная
// публикация того же Изменения модели возвращает прежнюю ссылку и новой
// версии не создаёт [CLAR-008].

import type {
  KitDataExport,
  PackagingReader,
  VersioningReader,
  WorkingCopies,
  WorkingCopyRecord,
  WorkingFilesSource,
} from './contracts.ts';
import type { ModelStorage, Reference, StoredFile } from '../domain/versioning.ts';
import { ModelAddress, referenceOf, missingPublishPart } from '../domain/versioning.ts';

export interface PublishVersionInput {
  readonly workDir: string;
}

export type PublishVersionOutput =
  | { readonly status: 'published'; readonly project: string; readonly model: string; readonly version: number; readonly reference: Reference }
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
  /** Сумма байтов для записей манифеста комплекта — криптография живёт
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

    // Уже опубликовано этим Изменением модели — прежняя ссылка без новой версии.
    if (record.publishedVersion !== undefined && record.publishedSha256 !== undefined) {
      return {
        status: 'published',
        project: record.project,
        model: record.model,
        version: record.publishedVersion,
        reference: { project: record.project, model: record.model, version: record.publishedVersion, sha256: record.publishedSha256 },
      };
    }

    const latest = await this.deps.reader.latestVersion(record.project, record.model);
    const version = latest === null ? 1 : latest.version + 1;
    const address = ModelAddress.from(record.project, record.model);

    // Модуль модели рабочего каталога — в model/ версии; файл модели —
    // по адресу пространства имён записи рабочего каталога.
    const moduleFiles = await this.deps.filesSource.moduleModelFiles(input.workDir);
    const missing = missingPublishPart(record.project, record.model, moduleFiles.map((file) => file.path));
    if (missing !== undefined) {
      return { status: 'refused', reason: `для публикации нет ${missing}` };
    }

    // Изменённое Изменение модели: публикация требует последнюю базовую
    // Версию модели — после открытия опубликована более поздняя, и дополнения
    // выведены против прежней; комплект собрался бы неполным.
    if (record.baseVersion !== undefined && latest !== null && latest.version !== record.baseVersion) {
      return {
        status: 'refused',
        reason:
          `базовая Версия модели ${record.baseVersion} не последняя — опубликована Версия модели ${latest.version}; ` +
          'дополнения выведены против прежней базовой Версии модели, откройте Изменение модели заново',
      };
    }

    // Данные комплекта — сборкой данных «Наката» без упаковки: локальные
    // пакеты драйвера публикации не нужны. Изменённое Изменение модели
    // собирает накопительные данные: базовый комплект из base/kit/ переходит
    // в них на прежних путях. Упаковка — действующая из S3; не подготовлена —
    // ошибка окружения с подсказкой (код 2).
    const kitOutput = await this.deps.kitDataExport(input.workDir).execute({
      ...(record.baseVersion === undefined ? {} : { expectsBaseKit: true }),
    });
    if (kitOutput.status === 'incomplete') {
      return { status: 'refused', reason: `Данные наката неполны: нет ${kitOutput.missing}` };
    }
    const packaging = await this.deps.packaging.readCurrent();
    if (packaging === null) {
      throw new Error('упаковка комплекта не подготовлена: в S3 нет kit/current.json; подготовка — mise run model-versioning-setup');
    }

    // Манифест комплекта Версии модели: данные с суммами и упаковка
    // описанием kit.json — команды наката и параметры потребителя те же;
    // пишется в состояние apply-data/<номер>/ как kit-manifest.json.
    const kitManifest = {
      origin: address.root,
      files: [
        ...kitOutput.files.map((file) => ({ path: file.path, sha256: this.deps.sha256(file.bytes), size: file.bytes.length })),
        ...packaging.description.files,
      ],
      applyCommands: packaging.description.applyCommands,
      consumerParameters: packaging.description.consumerParameters,
    };
    const kitFiles: StoredFile[] = kitOutput.files.map((file) => ({ path: `kit/${file.path}`, bytes: file.bytes }));
    const published = await this.deps.storage.publishVersion({
      project: record.project,
      model: record.model,
      version,
      history: kitFiles.filter((file) => file.path.startsWith('kit/changelogs/objects/')),
      files: [
        ...moduleFiles.map((file) => ({ path: `model/${file.path}`, bytes: file.bytes })),
        ...kitFiles.filter((file) => !file.path.startsWith('kit/changelogs/objects/')),
        { path: 'kit/manifest.json', bytes: new TextEncoder().encode(`${JSON.stringify(kitManifest, null, 2)}\n`) },
      ],
      packaging: {
        sha256: packaging.sha256,
        entries: packaging.description.files.map((file) => ({ path: `kit/${file.path}`, sha256: file.sha256, size: file.size })),
      },
    });
    await this.deps.workingCopies.markPublished(input.workDir, version, published.manifestSha256);

    return { status: 'published', project: record.project, model: record.model, version, reference: referenceOf(published) };
  }
}

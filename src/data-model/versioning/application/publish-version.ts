// Сценарий «Опубликовать Изменение модели»: модуль модели рабочего каталога
// и комплект Данных наката — сборкой «Наката» в память — записываются
// как новая Версия модели; номер — следующий за последним опубликованным.
// Повторная публикация того же Изменения модели возвращает прежнюю ссылку
// и новой версии не создаёт [CLAR-008].

import type {
  KitMemoryExport,
  VersioningReader,
  WorkingCopies,
  WorkingCopyRecord,
  WorkingFilesSource,
} from './contracts.ts';
import type { ModelStorage, Reference } from '../domain/versioning.ts';
import { referenceOf } from '../domain/versioning.ts';
import { missingPublishPart } from '../domain/versioning.ts';

export interface PublishVersionInput {
  readonly workDir: string;
}

export type PublishVersionOutput =
  | { readonly status: 'published'; readonly model: string; readonly version: number; readonly reference: Reference }
  | { readonly status: 'refused'; readonly reason: string };

export interface PublishVersionDeps {
  readonly storage: ModelStorage;
  readonly reader: VersioningReader;
  readonly workingCopies: WorkingCopies;
  readonly filesSource: WorkingFilesSource;
  /** Фабрика сборки комплекта в память — по фактическому рабочему каталогу:
   *  импорт создаёт каталог внутри сценария. */
  readonly kitExport: (workDir: string) => KitMemoryExport;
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
        model: record.model,
        version: record.publishedVersion,
        reference: { model: record.model, version: record.publishedVersion, sha256: record.publishedSha256 },
      };
    }

    const latest = await this.deps.reader.latestVersion(record.model);
    const version = latest === null ? 1 : latest.version + 1;
    const versionRoot = `models/${record.model}/versions/${version}`;

    // Модуль модели рабочего каталога — в model/ версии.
    const moduleFiles = await this.deps.filesSource.moduleModelFiles(input.workDir);
    const missing = missingPublishPart(moduleFiles.map((file) => file.path));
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

    // Комплект Данных наката — сборкой «Наката» в память, в kit/ версии;
    // изменённое Изменение модели собирает накопительный комплект: базовый
    // комплект из base/kit/ переходит в него на прежних путях.
    const kitExport = this.deps.kitExport(input.workDir);
    const kitOutput = await kitExport.assemble({
      origin: versionRoot,
      ...(record.baseVersion === undefined ? {} : { expectsBaseKit: true }),
    });
    if (kitOutput.status === 'incomplete') {
      return { status: 'refused', reason: `Данные наката неполны: нет ${kitOutput.missing}` };
    }

    const published = await this.deps.storage.publishVersion({
      model: record.model,
      version,
      files: [
        ...moduleFiles.map((file) => ({ path: `model/${file.path}`, bytes: file.bytes })),
        ...kitExport.files().map((file) => ({ path: `kit/${file.path}`, bytes: file.bytes })),
      ],
    });
    await this.deps.workingCopies.markPublished(input.workDir, version, published.manifestSha256);

    return { status: 'published', model: record.model, version, reference: referenceOf(published) };
  }
}

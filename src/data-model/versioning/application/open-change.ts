// Сценарий «Открыть Изменение модели»: новый идентификатор, рабочий каталог
// запуска; у модели есть Версия модели — модуль модели базовой версии
// скачивается в корень каталога. Выход — вид Изменения модели: новое или
// изменённое — и базовая Версия модели [CLAR-008].

import type { ChangeIdGenerator, VersioningReader, WorkingCopies } from './contracts.ts';
import { ChangeId, ModelAddress } from '../domain/versioning.ts';

export interface OpenChangeInput {
  readonly project: string;
  readonly model: string;
}

export type OpenChangeOutput =
  | {
      readonly status: 'opened';
      readonly workDir: string;
      readonly changeId: string;
      readonly project: string;
      readonly model: string;
      readonly kind: 'new' | 'changed';
      readonly baseVersion?: number;
      /** Путь комплекта базовой Версии модели в рабочем каталоге — для
       *  изменённого Изменения модели: вывод, подготовка и Сверка 2 получают
       *  его аргументом base_kit. */
      readonly baseKitDir?: string;
    }
  | { readonly status: 'refused'; readonly reason: string };

export interface OpenChangeDeps {
  readonly reader: VersioningReader;
  readonly workingCopies: WorkingCopies;
  readonly changeIds: ChangeIdGenerator;
}

export class OpenChangeUseCase {
  private readonly deps: OpenChangeDeps;

  constructor(deps: OpenChangeDeps) {
    this.deps = deps;
  }

  async execute(input: OpenChangeInput): Promise<OpenChangeOutput> {
    const address = ModelAddress.from(input.project, input.model);

    const latest = await this.deps.reader.latestVersion(address.project, address.model);
    const changeId = ChangeId.from(this.deps.changeIds.next());

    const { workDir } = await this.deps.workingCopies.create({
      project: address.project,
      model: address.model,
      changeId: changeId.value,
      ...(latest === null ? {} : { baseVersion: latest.version }),
    });

    if (latest === null) {
      return {
        status: 'opened',
        workDir,
        changeId: changeId.value,
        project: address.project,
        model: address.model,
        kind: 'new',
      };
    }

    // Модуль модели базовой версии — в корень рабочего каталога: путь
    // области model/<файл> становится <файл>.
    const baseFiles = await this.deps.reader.readVersionFiles(address.project, address.model, latest.version, 'model');
    if (baseFiles === null) {
      return {
        status: 'refused',
        reason: `базовая Версия модели ${latest.version} не читается: манифеста версии нет`,
      };
    }
    await this.deps.workingCopies.writeFiles(
      workDir,
      baseFiles.map((file) => ({ path: file.path.slice('model/'.length), bytes: file.bytes })),
    );

    // Комплект базовой Версии модели — в base/kit/: записи манифеста
    // раскладки 3 с путями kit/changelogs/, kit/opensearch/ и
    // kit/opensearch-mapping/ читаются по ключам — changeset из истории
    // наката, состояние из apply-data/<номер>/; упаковка не нужна — вывод
    // читает сгенерированное, сборка копирует файлы, Накат применяет
    // changelog и индексы.
    const baseKitFiles = await this.deps.reader.readVersionFiles(address.project, address.model, latest.version, 'kit');
    if (baseKitFiles === null) {
      return {
        status: 'refused',
        reason: `комплект базовой Версии модели ${latest.version} не читается: манифеста версии нет`,
      };
    }
    const baseKitDir = `${workDir}/base/kit`;
    await this.deps.workingCopies.writeFiles(
      workDir,
      baseKitFiles
        .filter((file) => file.path.startsWith('kit/changelogs/') || file.path.startsWith('kit/opensearch/') || file.path.startsWith('kit/opensearch-mapping/'))
        .map((file) => ({ path: `base/kit/${file.path.slice('kit/'.length)}`, bytes: file.bytes })),
    );

    return {
      status: 'opened',
      workDir,
      changeId: changeId.value,
      project: address.project,
      model: address.model,
      kind: 'changed',
      baseVersion: latest.version,
      baseKitDir,
    };
  }
}

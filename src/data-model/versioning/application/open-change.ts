// Сценарий «Открыть Изменение модели»: новый идентификатор, рабочий каталог
// запуска; у модели есть Версия модели — манифест в корне адреса — модуль
// модели скачивается в корень каталога, комплект базовой Версии модели —
// в base/kit/ по правилу раскладки. Выход — вид Изменения модели: новое
// или изменённое — и сумма манифеста базовой Версии модели [CLAR-008].
// Модели без манифеста в корне адреса открываются как новые: прежние
// раскладки не читаются и не переносятся.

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
      /** Сумма манифеста базовой Версии модели — для изменённого Изменения
       *  модели: публикация сверяет с ней действующую Версию модели. */
      readonly baseManifestSha256?: string;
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

    const current = await this.deps.reader.readManifest(address.project, address.model);
    const changeId = ChangeId.from(this.deps.changeIds.next());

    const { workDir } = await this.deps.workingCopies.create({
      project: address.project,
      model: address.model,
      changeId: changeId.value,
      ...(current === null ? {} : { baseManifestSha256: current.manifestSha256 }),
    });

    if (current === null) {
      return {
        status: 'opened',
        workDir,
        changeId: changeId.value,
        project: address.project,
        model: address.model,
        kind: 'new',
      };
    }

    // Модуль модели базовой Версии модели — в корень рабочего каталога:
    // путь области model/<файл> становится <файл>.
    const baseFiles = await this.deps.reader.readAreaFiles(address.project, address.model, 'model');
    if (baseFiles === null) {
      return {
        status: 'refused',
        reason: `базовая Версия модели не читается: манифеста в корне адреса ${address.root} нет`,
      };
    }
    await this.deps.workingCopies.writeFiles(
      workDir,
      baseFiles.map((file) => ({ path: file.path.slice('model/'.length), bytes: file.bytes })),
    );

    // Комплект базовой Версии модели — в base/kit/ по правилу раскладки:
    // changeset — из дерева Liquibase, корневой changelog, Index JSON
    // и дополнения mapping — из apply-data/opensearch/v1/; упаковка
    // не нужна — вывод читает сгенерированное, сборка копирует файлы,
    // Накат применяет changelog и индексы.
    const baseKitFiles = await this.deps.reader.readAreaFiles(address.project, address.model, 'kit');
    if (baseKitFiles === null) {
      return {
        status: 'refused',
        reason: `комплект базовой Версии модели не читается: манифеста в корне адреса ${address.root} нет`,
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
      baseManifestSha256: current.manifestSha256,
      baseKitDir,
    };
  }
}

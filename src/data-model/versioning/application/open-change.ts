// Сценарий «Открыть Изменение модели»: новый идентификатор, рабочий каталог
// запуска; вид определяется по проекту — есть манифест в корне адреса
// проекта, «изменённое»: модуль модели со всеми пакетами проекта
// скачивается в корень каталога, комплект базовой Версии модели проекта —
// в base/kit/ по правилу раскладки; нет манифеста — «новое». Запись
// рабочего каталога хранит модель — пакет, с которого начинается Изменение:
// формирование пишет в него. Прежние раскладки не читаются и не
// переносятся [CLAR-008].

import type { ChangeIdGenerator, VersioningReader, WorkingCopies } from './contracts.ts';
import { ChangeId, ModelAddress, ModelName } from '../domain/versioning.ts';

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
    const address = ModelAddress.from(input.project);
    const model = ModelName.from(input.model).value;

    const current = await this.deps.reader.readManifest(address.project);
    const changeId = ChangeId.from(this.deps.changeIds.next());

    const { workDir } = await this.deps.workingCopies.create({
      project: address.project,
      model,
      changeId: changeId.value,
      ...(current === null ? {} : { baseManifestSha256: current.manifestSha256 }),
    });

    if (current === null) {
      return {
        status: 'opened',
        workDir,
        changeId: changeId.value,
        project: address.project,
        model,
        kind: 'new',
      };
    }

    // Модуль модели базовой Версии модели проекта — со всеми пакетами —
    // в корень рабочего каталога: путь области model/<файл> становится
    // <файл>. Пакета открываемой модели в модуле может не быть: файл её
    // пакета создаёт формирование.
    const baseFiles = await this.deps.reader.readAreaFiles(address.project, 'model');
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

    // Комплект базовой Версии модели проекта — в base/kit/ по правилу
    // раскладки: changeset — из дерева Liquibase, корневой changelog,
    // Index JSON и дополнения mapping — из apply-data/opensearch/v1/;
    // упаковка не нужна — вывод читает сгенерированное, сборка копирует
    // файлы, Накат применяет changelog и индексы.
    const baseKitFiles = await this.deps.reader.readAreaFiles(address.project, 'kit');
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
      model,
      kind: 'changed',
      baseManifestSha256: current.manifestSha256,
      baseKitDir,
    };
  }
}

// Сценарий «Открыть Изменение модели»: новый идентификатор, рабочий каталог
// запуска; у модели есть Версия модели — модуль модели базовой версии
// скачивается в корень каталога. Выход — вид Изменения модели: новое или
// изменённое — и базовая Версия модели [CLAR-008].

import type { ChangeIdGenerator, VersioningReader, WorkingCopies } from './contracts.ts';
import { ChangeId, ModelName } from '../domain/versioning.ts';

export interface OpenChangeInput {
  readonly model: string;
}

export type OpenChangeOutput =
  | {
      readonly status: 'opened';
      readonly workDir: string;
      readonly changeId: string;
      readonly model: string;
      readonly kind: 'new' | 'changed';
      readonly baseVersion?: number;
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
    const model = ModelName.from(input.model);

    const latest = await this.deps.reader.latestVersion(model.value);
    const changeId = ChangeId.from(this.deps.changeIds.next());

    const { workDir } = await this.deps.workingCopies.create({
      model: model.value,
      changeId: changeId.value,
      ...(latest === null ? {} : { baseVersion: latest.version }),
    });

    if (latest === null) {
      return { status: 'opened', workDir, changeId: changeId.value, model: model.value, kind: 'new' };
    }

    // Модуль модели базовой версии — в корень рабочего каталога: путь
    // области model/<файл> становится <файл>.
    const baseFiles = await this.deps.reader.readVersionFiles(model.value, latest.version, 'model');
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

    return {
      status: 'opened',
      workDir,
      changeId: changeId.value,
      model: model.value,
      kind: 'changed',
      baseVersion: latest.version,
    };
  }
}

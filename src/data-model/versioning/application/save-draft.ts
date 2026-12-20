// Сценарий «Записать черновик»: модуль модели и apply-data/ рабочего
// каталога — зеркало в область своего Изменения модели в S3: появившиеся
// файлы записываются, исчезнувшие удаляются, перечень files.json замыкает
// запись [CLAR-008]. Каталог без записи рабочего каталога — отказ.

import type { WorkingCopies, WorkingCopyRecord, WorkingFilesSource } from './contracts.ts';
import type { DraftSnapshot, ModelStorage } from '../domain/versioning.ts';

export interface SaveDraftInput {
  readonly workDir: string;
}

export type SaveDraftOutput =
  | { readonly status: 'saved'; readonly project: string; readonly model?: string; readonly changeId: string; readonly files: number }
  | { readonly status: 'refused'; readonly reason: string };

export interface SaveDraftDeps {
  readonly storage: ModelStorage;
  readonly workingCopies: WorkingCopies;
  readonly filesSource: WorkingFilesSource;
}

export class SaveDraftUseCase {
  private readonly deps: SaveDraftDeps;

  constructor(deps: SaveDraftDeps) {
    this.deps = deps;
  }

  async execute(input: SaveDraftInput): Promise<SaveDraftOutput> {
    const record: WorkingCopyRecord | null = await this.deps.workingCopies.record(input.workDir);
    if (record === null) {
      return { status: 'refused', reason: `в рабочем каталоге нет записи: ${input.workDir}` };
    }

    // Модуль модели — в model/, Данные наката — в apply-data/.
    const moduleFiles = await this.deps.filesSource.moduleModelFiles(input.workDir);
    const applyDataFiles = await this.deps.filesSource.applyDataFiles(input.workDir);
    const files = [
      ...moduleFiles.map((file) => ({ path: `model/${file.path}`, bytes: file.bytes })),
      ...applyDataFiles,
    ];

    const snapshot: DraftSnapshot = {
      project: record.project,
      changeId: record.changeId,
      files,
    };
    await this.deps.storage.recordDraft(snapshot);

    return {
      status: 'saved',
      project: record.project,
      ...(record.model === undefined ? {} : { model: record.model }),
      changeId: record.changeId,
      files: files.length,
    };
  }
}

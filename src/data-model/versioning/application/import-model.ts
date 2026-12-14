// Сценарий «Импортировать модель»: однократная публикация Версии модели 1
// из каталога рабочего дерева — модуль модели и apply-data/ копируются
// во временный рабочий каталог и публикуются сценарием публикации.
// У модели уже есть Версия модели или материал неполон — отказ; временный
// рабочий каталог убирается в любом случае.

import type { ChangeIdGenerator, VersioningReader, WorkingCopies, WorkingFilesSource } from './contracts.ts';
import { ModelName } from '../domain/versioning.ts';
import { PublishVersionUseCase } from './publish-version.ts';
import type { PublishVersionOutput } from './publish-version.ts';

export interface ImportModelInput {
  readonly model: string;
  readonly from: string;
}

export type ImportModelOutput = PublishVersionOutput;

export interface ImportModelDeps {
  readonly reader: VersioningReader;
  readonly workingCopies: WorkingCopies;
  readonly filesSource: WorkingFilesSource;
  readonly changeIds: ChangeIdGenerator;
  readonly publish: PublishVersionUseCase;
}

export class ImportModelUseCase {
  private readonly deps: ImportModelDeps;

  constructor(deps: ImportModelDeps) {
    this.deps = deps;
  }

  async execute(input: ImportModelInput): Promise<ImportModelOutput> {
    const model = ModelName.from(input.model);

    const latest = await this.deps.reader.latestVersion(model.value);
    if (latest !== null) {
      return { status: 'refused', reason: `у модели ${model.value} уже есть Версия модели ${latest.version}` };
    }

    const changeId = this.deps.changeIds.next();
    const { workDir } = await this.deps.workingCopies.create({ model: model.value, changeId: `import-${changeId}` });

    try {
      const moduleFiles = await this.deps.filesSource.moduleModelFiles(input.from);
      const applyDataFiles = await this.deps.filesSource.applyDataFiles(input.from);
      await this.deps.workingCopies.writeFiles(workDir, [...moduleFiles, ...applyDataFiles]);

      return await this.deps.publish.execute({ workDir });
    } finally {
      await this.deps.workingCopies.remove(workDir);
    }
  }
}

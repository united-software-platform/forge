// Сценарий «Импортировать модель»: однократная публикация первой Версии
// модели из каталога рабочего дерева — модуль модели и apply-data/
// копируются во временный рабочий каталог и публикуются сценарием
// публикации. В корне адреса модели уже есть манифест или материал
// неполон — отказ; временный рабочий каталог убирается в любом случае.

import type { ChangeIdGenerator, VersioningReader, WorkingCopies, WorkingFilesSource } from './contracts.ts';
import { ModelAddress } from '../domain/versioning.ts';
import { PublishVersionUseCase } from './publish-version.ts';
import type { PublishVersionOutput } from './publish-version.ts';

export interface ImportModelInput {
  readonly project: string;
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
    const address = ModelAddress.from(input.project, input.model);

    const current = await this.deps.reader.readManifest(address.project, address.model);
    if (current !== null) {
      return { status: 'refused', reason: `у модели ${address.project}/${address.model} уже есть манифест в корне адреса — Версия модели опубликована` };
    }

    const changeId = this.deps.changeIds.next();
    const { workDir } = await this.deps.workingCopies.create({ project: address.project, model: address.model, changeId: `import-${changeId}` });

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

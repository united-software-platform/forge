// Сценарий «Убрать рабочий каталог»: удаление рабочего каталога запуска
// целиком — S3 не трогается. Каталог без записи — отказ, чужие каталоги
// не удаляются [CLAR-008].

import type { WorkingCopies } from './contracts.ts';

export interface CleanWorkingCopyInput {
  readonly workDir: string;
}

export type CleanWorkingCopyOutput =
  | { readonly status: 'cleaned'; readonly workDir: string }
  | { readonly status: 'refused'; readonly reason: string };

export interface CleanWorkingCopyDeps {
  readonly workingCopies: WorkingCopies;
}

export class CleanWorkingCopyUseCase {
  private readonly deps: CleanWorkingCopyDeps;

  constructor(deps: CleanWorkingCopyDeps) {
    this.deps = deps;
  }

  async execute(input: CleanWorkingCopyInput): Promise<CleanWorkingCopyOutput> {
    const record = await this.deps.workingCopies.record(input.workDir);
    if (record === null) {
      return { status: 'refused', reason: `в рабочем каталоге нет записи: ${input.workDir}` };
    }
    await this.deps.workingCopies.remove(input.workDir);
    return { status: 'cleaned', workDir: input.workDir };
  }
}

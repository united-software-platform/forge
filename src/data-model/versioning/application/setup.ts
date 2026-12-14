// Сценарий «Подготовить бакет»: создать бакет, если его нет; существующий —
// не ошибка и не изменение.

import type { BucketSetup } from './contracts.ts';

export type SetupOutput = { readonly status: 'created' | 'exists' };

export interface SetupDeps {
  readonly bucketSetup: BucketSetup;
}

export class SetupUseCase {
  private readonly deps: SetupDeps;

  constructor(deps: SetupDeps) {
    this.deps = deps;
  }

  async execute(): Promise<SetupOutput> {
    return { status: await this.deps.bucketSetup.ensure() };
  }
}

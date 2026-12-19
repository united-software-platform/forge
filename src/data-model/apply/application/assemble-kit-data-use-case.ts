// Сценарий использования «Сборка данных комплекта» — одно действие
// execute [CLAR-008]: прочитать файлы Данных наката, проверить полноту тем
// же правилом Домена, что и экспорт полного комплекта, и собрать данные —
// слияние с базовым комплектом и корневой changelog — портом сборки.
// Упаковку сценарий не собирает: публикация берёт её из S3, локальные
// пакеты драйвера не нужны.

import { missingApplyDataPart, missingBaseKitPart } from '../domain/kit-contents.ts';
import type { KitDataAssembler, KitDataSource, KitFile } from './contracts.ts';

export type AssembleKitDataOutput =
  | { readonly status: 'assembled'; readonly files: readonly KitFile[] }
  | { readonly status: 'incomplete'; readonly missing: string };

export interface AssembleKitDataDeps {
  readonly dataSource: KitDataSource;
  readonly dataAssembler: KitDataAssembler;
}

export class AssembleKitDataUseCase {
  private readonly deps: AssembleKitDataDeps;

  constructor(deps: AssembleKitDataDeps) {
    this.deps = deps;
  }

  async execute(input: { readonly expectsBaseKit?: boolean }): Promise<AssembleKitDataOutput> {
    const layout = await this.deps.dataSource.read();

    const missing = missingApplyDataPart(layout.dataFiles.map((file) => file.path));
    if (missing !== undefined) {
      return { status: 'incomplete', missing };
    }
    if (input.expectsBaseKit === true) {
      const baseKitMissing = missingBaseKitPart((layout.baseKitFiles ?? []).map((file) => file.path));
      if (baseKitMissing !== undefined) {
        return { status: 'incomplete', missing: `базового комплекта — ${baseKitMissing}` };
      }
    }

    return { status: 'assembled', files: this.deps.dataAssembler.assemble(layout) };
  }
}

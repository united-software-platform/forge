// Сценарий использования «Экспорт комплекта Данных наката» — одно действие
// execute [CLAR-008]: прочитать раскладку, проверить полноту Данных наката
// правилом Домена и передать файлы писателю комплекта [CLAR-012..013].
// Раскладку и запись выполняет Инфраструктура через порты; копирование —
// байт-в-байт, каталог результата сценарий не меняет [CLAR-016].

import { missingApplyDataPart } from '../domain/kit-contents.ts';
import type {
  ApplyDataLayoutSource,
  KitManifest,
  KitWriter,
} from './contracts.ts';

export type ExportApplyDataKitOutput =
  | { readonly status: 'written'; readonly manifest: KitManifest }
  | { readonly status: 'incomplete'; readonly missing: string };

export interface ExportApplyDataKitDeps {
  readonly layoutSource: ApplyDataLayoutSource;
  readonly kitWriter: KitWriter;
}

export interface ExportApplyDataKitInput {
  /** Происхождение комплекта для манифеста. */
  readonly origin: string;
}

export class ExportApplyDataKitUseCase {
  private readonly deps: ExportApplyDataKitDeps;

  constructor(deps: ExportApplyDataKitDeps) {
    this.deps = deps;
  }

  async execute(input: ExportApplyDataKitInput): Promise<ExportApplyDataKitOutput> {
    const layout = await this.deps.layoutSource.read();

    const missing = missingApplyDataPart(layout.dataFiles.map((file) => file.path));
    if (missing !== undefined) {
      return { status: 'incomplete', missing };
    }

    const manifest = await this.deps.kitWriter.write({
      origin: input.origin,
      dataFiles: layout.dataFiles,
      driverFiles: layout.driverFiles,
    });
    return { status: 'written', manifest };
  }
}

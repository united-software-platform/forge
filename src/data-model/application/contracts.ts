// Контракты чтения Приложения: Модель данных модуля proto/ и конфигурация
// целей моделируемого проекта. Общие для всех Инструментов forge [CLAR-010..012].

import type { ModelSource } from '../domain/source.ts';
import type { Violation } from '../domain/violation.ts';

/** Порт чтения Модели данных модуля proto/. */
export interface ModelReader {
  read(): Promise<ModelReadResult>;
}

export type ModelReadResult =
  | { readonly kind: 'empty' }
  | { readonly kind: 'module'; readonly source: ModelSource };

/** Конфигурация целей из forge.yaml моделируемого проекта. */
export interface TargetConfiguration {
  readonly postgresql?: { readonly schema: string };
  readonly opensearch?: { readonly indexPrefix: string };
}

/** Порт чтения конфигурации целей. */
export interface ConfigReader {
  read(): Promise<ConfigReadResult>;
}

export interface ConfigReadResult {
  readonly config?: TargetConfiguration;
  readonly violations: readonly Violation[];
}

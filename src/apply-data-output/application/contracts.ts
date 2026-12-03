// Контракты Приложения: сценарий «Вывод данных наката», его выходной контракт
// и порты, реализации которых живут в Инфраструктуре [CLAR-010..012].

import type { DomainModel } from '../domain/model.ts';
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

/** Файл каталога результата: путь относительно apply-data/ и содержимое. */
export interface ResultFile {
  readonly path: string;
  readonly content: string;
}

/** Порт записи каталога результата. */
export interface ResultWriter {
  write(files: readonly ResultFile[]): Promise<void>;
}

/** Контракт адаптера реляционной цели. */
export interface PostgresqlTargetAdapter {
  render(model: DomainModel, target: { readonly schema: string }): readonly ResultFile[];
}

/** Контракт адаптера поисковой цели. */
export interface OpensearchTargetAdapter {
  render(model: DomainModel, target: { readonly indexPrefix: string }): readonly ResultFile[];
}

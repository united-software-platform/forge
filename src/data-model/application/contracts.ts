// Контракты чтения Приложения: Модель данных модуля proto/ моделируемого
// проекта. Общие для всех Инструментов forge [CLAR-010..012].

import type { ModelSource } from '../domain/source.ts';

/** Порт чтения Модели данных модуля proto/. */
export interface ModelReader {
  read(): Promise<ModelReadResult>;
}

export type ModelReadResult =
  | { readonly kind: 'empty' }
  | { readonly kind: 'module'; readonly source: ModelSource };

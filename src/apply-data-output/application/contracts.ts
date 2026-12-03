// Контракты Приложения: сценарий «Вывод данных наката», порты записи результата
// и контракты адаптеров целей; реализации живут в Инфраструктуре [CLAR-010..012].
// Чтение модели и конфигурации — общие контракты src/data-model/.

import type { DomainModel } from '../../data-model/domain/model.ts';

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

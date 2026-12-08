// Контракты Приложения: сценарий «Вывод данных наката», порты записи результата,
// часы и контракты адаптеров целей; реализации живут в Инфраструктуре [CLAR-010..012].
// Чтение модели и конфигурации — общие контракты src/data-model/.

import type { DomainModel } from '../../index.ts';
import type { VersionTimestamp } from '../domain/version-timestamp.ts';

/** Файл каталога результата: путь относительно apply-data/ и содержимое. */
export interface ResultFile {
  readonly path: string;
  readonly content: string;
}

/** Порт записи каталога результата. */
export interface ResultWriter {
  write(files: readonly ResultFile[]): Promise<void>;
}

/** Порт часов: текущий момент для базовой отметки имён файлов changeset. */
export interface Clock {
  now(): Date;
}

/** Контракт адаптера реляционной цели: базовая отметка — из часов Инструмента. */
export interface PostgresqlTargetAdapter {
  render(
    model: DomainModel,
    target: { readonly schema: string },
    baseTimestamp: VersionTimestamp,
  ): readonly ResultFile[];
}

/** Контракт адаптера поисковой цели. */
export interface OpensearchTargetAdapter {
  render(model: DomainModel, target: { readonly indexPrefix: string }): readonly ResultFile[];
}

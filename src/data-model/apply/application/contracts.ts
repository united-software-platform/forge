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

/** Файл комплекта: относительный путь внутри комплекта и содержимое байт. */
export interface KitFile {
  readonly path: string;
  readonly bytes: Uint8Array;
}

/** Раскладка, из которой собирается комплект: файлы Данных наката каталога
 *  результата и пакеты драйвера PostgreSQL каталога запуска forge. */
export interface ApplyDataLayout {
  readonly dataFiles: readonly KitFile[];
  readonly driverFiles: readonly KitFile[];
}

/** Порт источника раскладки: прочитать файлы Данных наката и пакеты драйвера.
 *  Пакеты не подготовлены — ошибка окружения с подсказкой о подготовке. */
export interface ApplyDataLayoutSource {
  read(): Promise<ApplyDataLayout>;
}

/** Состав комплекта для писателя: происхождение и копируемые файлы. */
export interface KitContents {
  readonly origin: string;
  readonly dataFiles: readonly KitFile[];
  readonly driverFiles: readonly KitFile[];
}

/** Запись манифеста: путь файла внутри комплекта, контрольная сумма и размер. */
export interface KitManifestEntry {
  readonly path: string;
  readonly sha256: string;
  readonly size: number;
}

/** Команда наката цели из манифеста. */
export interface KitApplyCommand {
  readonly target: string;
  readonly command: string;
}

/** Параметр потребителя из манифеста: задаётся окружением при накате. */
export interface KitConsumerParameter {
  readonly name: string;
  readonly description: string;
  readonly required: boolean;
}

/** Манифест комплекта: происхождение, файлы с контрольными суммами,
 *  команды наката по целям и параметры потребителя. */
export interface KitManifest {
  readonly origin: string;
  readonly files: readonly KitManifestEntry[];
  readonly applyCommands: readonly KitApplyCommand[];
  readonly consumerParameters: readonly KitConsumerParameter[];
}

/** Порт писателя комплекта: записывает файлы байт-в-байт, собирает
 *  манифест, инструкцию и сценарий наката; возвращает манифест. */
export interface KitWriter {
  write(contents: KitContents): Promise<KitManifest>;
}

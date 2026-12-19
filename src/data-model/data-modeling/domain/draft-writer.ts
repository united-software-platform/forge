// Контракт записи черновика — только изменяющие операции, объявлен в Домене
// [CQRS-001..002]: запись плана правки с возвратом прежнего содержания,
// восстановление, создание модуля новой модели и удаление созданного (D3).

import type { EditPlan } from './plan.ts';

/** Прежнее состояние файла: путь относительно проекта и байты до правки. */
export interface PreviousFileContent {
  readonly path: string;
  /** Содержимое до правки; файл не существовал — undefined, restore удаляет его. */
  readonly content?: string;
}

/** Модуль новой модели: переменная часть — пространство имён записи. */
export interface ModuleScaffold {
  readonly packageName: string;
  /** Файл модели относительно проекта: proto/<проект>/<модель>/v1/<модель>.proto. */
  readonly modelFilePath: string;
}

export interface ModelDraftWriter {
  /** Записывает план в файл черновика; возвращает прежнее содержание изменённых файлов. */
  apply(plan: EditPlan): Promise<readonly PreviousFileContent[]>;
  /** Возвращает файлам переданное прежнее содержание. */
  restore(files: readonly PreviousFileContent[]): Promise<void>;
  /** Создаёт модуль новой модели; возвращает пути созданных файлов. */
  createModule(scaffold: ModuleScaffold): Promise<readonly string[]>;
  /** Удаляет созданные createModule файлы, включая опустевшие каталоги. */
  removeCreated(paths: readonly string[]): Promise<void>;
}

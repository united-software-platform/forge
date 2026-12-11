// Контракты Приложения «Наряда»: порты, реализации которых живут
// в Инфраструктуре [CLAR-010..012] — хранилище каталога нарядов, чтение
// журнала запуска со смещением, запуск супервизора, сигнал решения,
// экспортёр комплекта Данных наката, часы и идентификаторы. Знание формата
// вывода сеанса и раскладки файлов — только в реализациях портов.

import type { StopSignFile } from '../domain/work-order-repository.ts';
import type { WorkOrderEvent, WorkOrderRecord } from '../domain/work-order.ts';

/** Порт хранилища Наряда — чтение каталога нарядов (CQRS-003..004):
 *  записи целиком, без изменяющих операций. */
export interface WorkOrderStore {
  /** Записи всех Нарядов каталога. */
  list(): Promise<readonly WorkOrderRecord[]>;
  /** Запись Наряда по идентификатору; undefined — Наряда нет. */
  load(id: string): Promise<WorkOrderRecord | undefined>;
}

/** Переведённая строка журнала запуска: событие домена, отметка записи
 *  супервизора или нераспознанная строка — знакомый тип в непривычной форме
 *  и неизвестный тип считаются (D4). */
export interface TranslatedLine {
  readonly event?: WorkOrderEvent;
  /** Epoch-мс записи супервизора: heartbeat, старт и выход процесса. */
  readonly supervisorAt?: number;
  readonly unrecognized?: boolean;
}

/** Дочитанный хвост журнала: переведённые строки и смещение конца. */
export interface JournalTail {
  readonly records: readonly TranslatedLine[];
  /** Смещение конца прочитанного — новая точка свёртки. */
  readonly endOffset: number;
}

/** Порт чтения журнала запуска со смещения: строки журнала запуска Наряда
 *  переводятся в записи; недописанная строка не читается (D3). Запись Наряда
 *  несёт смещение свёртки и идентификаторы запуска и сеанса для перевода. */
export interface JournalReader {
  read(record: WorkOrderRecord): Promise<JournalTail>;
}

/** Порт запуска супервизора: порождает отсоединённый процесс супервизора
 *  запуска и возвращает идентификатор сеанса (D3). */
export interface SupervisorLauncher {
  launch(order: WorkOrderRecord): Promise<{ readonly sessionId: string }>;
}

/** Порт сигнала решения: обмен с Инструментом ожидания решения — файлом
 *  decisions/<qid>.json (D6..D7). */
export interface DecisionSignal {
  /** Записывает ответ на вопрос стоп-знака. */
  submit(workOrderId: string, runNumber: number, questionId: string, answer: string): Promise<void>;
  /** Ждёт до limitMs, что процесс забрал решение; false — время вышло. */
  awaitTaken(workOrderId: string, runNumber: number, questionId: string, limitMs: number): Promise<boolean>;
  /** Ждёт ли сеанс ответ на вопрос — по маркеру ожидания (D6). */
  sessionWaiting(workOrderId: string, runNumber: number, questionId: string): Promise<boolean>;
}

/** Порт читателя файлов стоп-знака (D16..D17): снимок каталога запуска
 *  отдаёт файлы с содержимым, контрольными суммами и путями относительно
 *  каталога проекта. Снимка нет или он не сделан — отказ с причиной. */
export interface StopSignFilesReader {
  read(input: {
    readonly workOrderId: string;
    readonly runNumber: number;
    readonly questionId: string;
  }): Promise<
    | { readonly status: 'files'; readonly draft: readonly StopSignFile[]; readonly applyData: readonly StopSignFile[] }
    | { readonly status: 'refused'; readonly reason: string }
  >;
}

/** Порт сигнала остановки (D19): подать сигнал запуску и ждать выхода
 *  сеанса — по записи process-exit в журнале запуска. */
export interface StopSignal {
  /** Записывает сигнал остановки — супервизор завершает сеанс. */
  request(workOrderId: string, runNumber: number): Promise<void>;
  /** Ждёт до limitMs выхода сеанса; false — время вышло. */
  awaitExited(workOrderId: string, runNumber: number, limitMs: number): Promise<boolean>;
}

/** Комплект Данных наката в ответе инструмента результата. */
export interface WorkOrderKit {
  readonly manifestOrigin: string;
  readonly manifestFiles: readonly { readonly path: string; readonly sha256: string; readonly size: number }[];
  /** Записанные файлы комплекта — при указанном каталоге. */
  readonly writtenTo: string | null;
  /** Текстовые файлы комплекта для ответа без каталога; драйвер отдаётся
   *  только записью на диск. */
  readonly textFiles: readonly { readonly path: string; readonly content: string }[] | null;
}

/** Порт экспортёра комплекта: собирает комплект из снимка Данных наката
 *  запуска один раз и копирует или отдаёт текстом (D10, D14). */
export interface KitExporter {
  export(input: {
    readonly workOrderId: string;
    readonly runNumber: number;
    readonly dest: string | undefined;
    readonly destRoots: readonly string[];
  }): Promise<{ readonly status: 'kit'; readonly kit: WorkOrderKit } | { readonly status: 'refused'; readonly reason: string }>;
}

/** Порт часов: текущий момент — для распознавания прерывания по молчанию. */
export interface WorkOrderClock {
  now(): Date;
}

/** Порт идентификаторов: идентификатор нового Наряда. */
export interface WorkOrderIdGenerator {
  next(): string;
}

/** Ошибка сохранения: редакция записи разошлась с хранимой — одновременные
 *  записи не затирают друг друга (D2). Сверка и повтор — в сценариях. */
export class WorkOrderRevisionConflict extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkOrderRevisionConflict';
  }
}

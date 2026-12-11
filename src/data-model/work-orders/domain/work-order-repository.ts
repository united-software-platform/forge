// Контракт записи Наряда (CQRS-001..002): сохранение агрегата целиком,
// чтения в контракте нет. Реализация в Инфраструктуре пишет order.json
// каталога наряда через временный файл и переименование, сверяя редакцию:
// одновременные записи не затирают друг друга (D2).
// Здесь же модель чтения WorkOrderView — форма ответа инструмента состояния;
// чтение каталога объявлено портом Приложения (CQRS-003).

import type {
  NodeActivity,
  PassedStage,
  PendingQuestion,
  RecordedDecision,
  StopSignNumber,
  WorkOrder,
  WorkOrderLaunchArguments,
  WorkOrderOutcome,
  WorkOrderReport,
  WorkOrderState,
} from './work-order.ts';

export interface WorkOrderRepository {
  /** Сохраняет агрегат целиком; редакция в записи сверяется с хранимой. */
  save(order: WorkOrder): Promise<void>;
}

/** Ожидающий стоп-знак в модели чтения: вопрос с отчётом и признаком,
 *  ждёт ли сеанс ответ — по маркеру Инструмента ожидания решения (D6). */
export interface PendingQuestionView {
  readonly id: string;
  readonly stopSign: PendingQuestion['stopSign'];
  readonly question: string;
  readonly report: string;
  readonly sessionWaiting: boolean;
}

/** Строка перечня стоп-знаков в модели чтения: идентификатор вопроса,
 *  номер стоп-знака, номер попытки и передано ли решение (D18). */
export interface StopSignView {
  readonly questionId: string;
  readonly stopSign: StopSignNumber;
  readonly attempt: number;
  readonly decided: boolean;
}

/** Модель чтения состояния Наряда — ответ инструмента get_work_order. */
export interface WorkOrderView {
  readonly id: string;
  readonly state: WorkOrderState;
  readonly stateTitle: string;
  readonly intent: string;
  readonly arguments: WorkOrderLaunchArguments;
  readonly runNumber: number;
  readonly sessionId: string | null;
  readonly harnessRunId: string | null;
  readonly stageNames: readonly string[];
  readonly stage: string | null;
  readonly attempt: number | null;
  readonly passedStages: readonly PassedStage[];
  readonly pendingQuestion: PendingQuestionView | null;
  readonly lastDecision: RecordedDecision | null;
  readonly outcome: WorkOrderOutcome | null;
  readonly outcomeReason: string | null;
  readonly report: WorkOrderReport | null;
  /** Сообщения хода процесса — 200 последних, в порядке появления (D18). */
  readonly log: readonly string[];
  /** Работающие узлы процесса — LLM-агенты на этапах (D18). */
  readonly activity: readonly NodeActivity[];
  /** Находки запуска — 200 последних (D18). */
  readonly findings: readonly string[];
  /** Стоп-знаки текущего запуска (D18). */
  readonly stopSigns: readonly StopSignView[];
  /** Строки знакомого типа в непривычной форме — считаются и показываются. */
  readonly unrecognizedLines: number;
}

/** Файл стоп-знака — материал дословно (D17): путь относительно каталога
 *  проекта, контрольная сумма, размер и содержимое. */
export interface StopSignFile {
  readonly path: string;
  readonly sha256: string;
  readonly size: number;
  readonly content: string;
}

/** Модель чтения инструмента стоп-знака (D17): вопрос, отчёт, признак
 *  ожидания сеансом, решение и ответ, если они были, и файлы — черновик
 *  на каждом стоп-знаке, Данные наката на стоп-знаках 2 и 3. */
export interface WorkOrderStopSignView {
  readonly questionId: string;
  readonly stopSign: StopSignNumber;
  readonly attempt: number;
  readonly question: string;
  readonly report: string;
  readonly sessionWaiting: boolean;
  readonly decision: RecordedDecision | null;
  readonly draft: readonly StopSignFile[];
  readonly applyData: readonly StopSignFile[];
}

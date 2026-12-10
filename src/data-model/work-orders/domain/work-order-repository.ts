// Контракт записи Наряда (CQRS-001..002): сохранение агрегата целиком,
// чтения в контракте нет. Реализация в Инфраструктуре пишет order.json
// каталога наряда через временный файл и переименование, сверяя редакцию:
// одновременные записи не затирают друг друга (D2).
// Здесь же модель чтения WorkOrderView — форма ответа инструмента состояния;
// чтение каталога объявлено портом Приложения (CQRS-003).

import type {
  PassedStage,
  PendingQuestion,
  RecordedDecision,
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
  /** Строки знакомого типа в непривычной форме — считаются и показываются. */
  readonly unrecognizedLines: number;
}

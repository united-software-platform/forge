// Агрегат «Наряд» (D1–D8): заказ на выполнение Рабочего процесса изменения
// модели. Состояния — «создан», «выполняется», «ждёт решения», «завершён»,
// «прерван»; исход завершения — принято, отклонено, не доведено. Метод
// apply сворачивает события домена — их переводит переводчик вывода сеанса
// (D4); команды start, submitDecision и markInterrupted проверяют инварианты
// здесь, в Домене. Домен ничего не знает о файлах, сеансах и MCP.

import { decisionAnswer, decisionProblem } from './decision-answer.ts';

/** Состояние Наряда. */
export type WorkOrderState = 'created' | 'running' | 'awaiting_decision' | 'finished' | 'interrupted';

/** Исход завершённого Наряда. */
export type WorkOrderOutcome = 'accepted' | 'rejected' | 'not_completed';

/** Номер стоп-знака Рабочего процесса. */
export type StopSignNumber = 1 | 2 | 3;

/** Заголовки состояния Наряда — для отказов и моделей чтения. */
export const WORK_ORDER_STATE_TITLES: Readonly<Record<WorkOrderState, string>> = {
  created: 'создан',
  running: 'выполняется',
  awaiting_decision: 'ждёт решения',
  finished: 'завершён',
  interrupted: 'прерван',
};

/** Отчёт запуска — заключение Рабочего процесса изменения модели. */
export interface WorkOrderReport {
  readonly conclusion: string;
  readonly findings: readonly string[];
  readonly verified: readonly string[];
  readonly notCovered: readonly string[];
}

/** Аргументы запуска сохранённого Рабочего процесса `model-change` —
 *  передаются ему дословно; имена совпадают с аргументами процесса. */
export interface WorkOrderLaunchArguments {
  readonly project: string;
  readonly package: string;
  readonly database: string;
  readonly index_prefix: string;
  readonly max_attempts: number;
  readonly insecure_tls: boolean;
}

/** Ожидающий вопрос стоп-знака. */
export interface PendingQuestion {
  readonly id: string;
  readonly stopSign: StopSignNumber;
  readonly question: string;
  readonly report: string;
}

/** Пройденный этап с результатом — строка «попытка, этап, результат». */
export interface PassedStage {
  readonly attempt: number;
  readonly stage: string;
  readonly result: string;
}

/** Кто ответил на стоп-знаке. */
export type WorkOrderDecider = 'human' | 'agent';

/** Действие решения на стоп-знаках 1 и 2. */
export type WorkOrderAction = 'continue' | 'rework' | 'stop';

/** Решение вызвавшего на стоп-знаке (D7). */
export interface WorkOrderDecision {
  readonly decider: WorkOrderDecider;
  readonly action?: WorkOrderAction;
  readonly reason?: string;
  readonly intent?: string;
  readonly business?: string;
  readonly development?: string;
}

/** Записанное решение: вопрос, ввод и ответ, ушедший процессу дословно. */
export interface RecordedDecision {
  readonly questionId: string;
  readonly stopSign: StopSignNumber;
  readonly decision: WorkOrderDecision;
  readonly answer: string;
}

/** События домена Наряда — перевод строк вывода сеанса (D4). */
export type WorkOrderEvent =
  | { readonly type: 'run-launched'; readonly runId: string; readonly stages: readonly string[]; readonly sessionId: string | null }
  | { readonly type: 'stage-entered'; readonly stage: string }
  | { readonly type: 'run-logged'; readonly message: string }
  | { readonly type: 'stage-reported'; readonly attempt: number; readonly stage: string; readonly result: string }
  | { readonly type: 'question-raised'; readonly questionId: string; readonly stopSign: StopSignNumber; readonly question: string; readonly report: string }
  | { readonly type: 'question-resolved'; readonly questionId: string; readonly answer: string }
  | { readonly type: 'run-completed'; readonly report: WorkOrderReport; readonly outcome: WorkOrderOutcome | undefined }
  | { readonly type: 'process-exited'; readonly code: number | null; readonly signal: string | null };

/** Запись Наряда — order.json каталога наряда: агрегат целиком
 *  с редакцией для сверки одновременных записей (D2). */
export interface WorkOrderRecord {
  readonly id: string;
  revision: number;
  intent: string;
  readonly arguments: WorkOrderLaunchArguments;
  state: WorkOrderState;
  runNumber: number;
  sessionId: string | null;
  /** Идентификатор головного сеанса из строки run-launched — уведомления
   *  итога относятся к нему. */
  harnessSessionId: string | null;
  harnessRunId: string | null;
  stageNames: readonly string[];
  stage: string | null;
  attempt: number | null;
  passedStages: PassedStage[];
  pendingQuestion: PendingQuestion | null;
  lastDecision: RecordedDecision | null;
  outcome: WorkOrderOutcome | null;
  outcomeReason: string | null;
  report: WorkOrderReport | null;
  /** Смещение свёртки журнала: строки до него уже в записи (D3). */
  foldOffset: number;
  /** Отметка последней записи супервизора (epoch-мс) — для распознавания
   *  прерывания по молчанию; интерпретирует её Приложение. */
  lastSupervisorAt: number | null;
}

/** Ошибка домена Наряда: нарушенный инвариант или отказ команды. */
export class WorkOrderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkOrderError';
  }
}

/** Причина прерывания: процесс вышел, не оставив итога. */
export const OUTCOME_NOT_RECEIVED = 'итог не получен';

/** Причина прерывания: заключение не распознано ни в один исход. */
export const OUTCOME_NOT_RECOGNIZED = 'исход не распознан';

export class WorkOrder {
  private readonly record: WorkOrderRecord;

  private constructor(record: WorkOrderRecord) {
    this.record = record;
  }

  /** Новый Наряд: Намерение и аргументы запуска, состояние «создан». */
  static create(id: string, intent: string, launchArguments: WorkOrderLaunchArguments): WorkOrder {
    return new WorkOrder({
      id,
      revision: 0,
      intent,
      arguments: launchArguments,
      state: 'created',
      runNumber: 0,
      sessionId: null,
      harnessSessionId: null,
      harnessRunId: null,
      stageNames: [],
      stage: null,
      attempt: null,
      passedStages: [],
      pendingQuestion: null,
      lastDecision: null,
      outcome: null,
      outcomeReason: null,
      report: null,
      foldOffset: 0,
      lastSupervisorAt: null,
    });
  }

  /** Восстановление из записи каталога наряда. */
  static fromRecord(record: WorkOrderRecord): WorkOrder {
    return new WorkOrder({ ...record, passedStages: [...record.passedStages] });
  }

  /** Снимок записи — для сохранения и моделей чтения. */
  toRecord(): WorkOrderRecord {
    return { ...this.record, passedStages: [...this.record.passedStages] };
  }

  get id(): string {
    return this.record.id;
  }

  get revision(): number {
    return this.record.revision;
  }

  get state(): WorkOrderState {
    return this.record.state;
  }

  get intent(): string {
    return this.record.intent;
  }

  get arguments(): WorkOrderLaunchArguments {
    return this.record.arguments;
  }

  get runNumber(): number {
    return this.record.runNumber;
  }

  get pendingQuestion(): PendingQuestion | null {
    return this.record.pendingQuestion;
  }

  get outcome(): WorkOrderOutcome | null {
    return this.record.outcome;
  }

  /** Запуск Рабочего процесса: новый номер запуска, данные запуска чистые.
   *  Допустим из «создан», «прерван» и «не доведено» — принятый и отклонённый
   *  Наряд и идущий Наряд не запускаются. */
  start(): void {
    const state = this.record.state;
    const restartable =
      state === 'created' ||
      state === 'interrupted' ||
      (state === 'finished' && this.record.outcome === 'not_completed');
    if (!restartable) {
      const detail =
        state === 'finished' && this.record.outcome !== null
          ? ` с исходом «${outcomeTitle(this.record.outcome)}»`
          : '';
      throw new WorkOrderError(
        `запуск возможен из «создан», «прерван» и «не доведено»; Наряд «${WORK_ORDER_STATE_TITLES[state]}»${detail}`,
      );
    }
    this.record.runNumber += 1;
    this.record.state = 'running';
    this.record.sessionId = null;
    this.record.harnessSessionId = null;
    this.record.harnessRunId = null;
    this.record.stageNames = [];
    this.record.stage = null;
    this.record.attempt = null;
    this.record.passedStages = [];
    this.record.pendingQuestion = null;
    this.record.lastDecision = null;
    this.record.outcome = null;
    this.record.outcomeReason = null;
    this.record.report = null;
    this.record.foldOffset = 0;
    this.record.lastSupervisorAt = null;
  }

  /** Идентификатор сеанса — записывает супервизор после порождения. */
  noteSession(sessionId: string): void {
    this.record.sessionId = sessionId;
  }

  /** Сдвигает точку свёртки журнала и отметку последней записи супервизора. */
  advanceFold(endOffset: number, lastSupervisorAt: number | null): void {
    this.record.foldOffset = endOffset;
    this.record.lastSupervisorAt = lastSupervisorAt;
  }

  /** Синхронизирует редакцию после успешной записи: хранилище пишет
   *  редакцию на единицу больше ожидаемой и сообщает её агрегату. */
  adoptRevision(revision: number): void {
    this.record.revision = revision;
  }

  /** Сворачивает событие домена в запись (D4). Чтение не падает:
   *  события применяются к текущей записи как есть. */
  apply(event: WorkOrderEvent): void {
    switch (event.type) {
      case 'run-launched':
        this.record.harnessRunId = event.runId;
        this.record.harnessSessionId = event.sessionId ?? this.record.harnessSessionId;
        this.record.stageNames = [...event.stages];
        break;
      case 'stage-entered':
        this.record.stage = event.stage;
        break;
      case 'run-logged':
        break;
      case 'stage-reported':
        this.record.attempt = event.attempt;
        this.record.passedStages.push({ attempt: event.attempt, stage: event.stage, result: event.result });
        break;
      case 'question-raised':
        this.record.pendingQuestion = {
          id: event.questionId,
          stopSign: event.stopSign,
          question: event.question,
          report: event.report,
        };
        this.record.state = 'awaiting_decision';
        break;
      case 'question-resolved':
        if (this.record.pendingQuestion?.id === event.questionId) {
          this.record.pendingQuestion = null;
        }
        if (this.record.state === 'awaiting_decision') {
          this.record.state = 'running';
        }
        break;
      case 'run-completed':
        this.record.report = event.report;
        if (event.outcome === undefined) {
          this.record.state = 'interrupted';
          this.record.outcomeReason = OUTCOME_NOT_RECOGNIZED;
        } else {
          this.record.outcome = event.outcome;
          this.record.outcomeReason = null;
          this.record.state = 'finished';
        }
        break;
      case 'process-exited':
        if (this.record.state === 'running' || this.record.state === 'awaiting_decision') {
          this.record.state = 'interrupted';
          this.record.outcomeReason = OUTCOME_NOT_RECEIVED;
        }
        break;
    }
  }

  /** Передаёт решение на ожидающий вопрос стоп-знака: инварианты — в Домене.
   *  Возвращает текст ответа, уходящий процессу дословно. */
  submitDecision(decision: WorkOrderDecision): string {
    const question = this.record.pendingQuestion;
    if (this.record.state !== 'awaiting_decision' || question === null) {
      throw new WorkOrderError('Наряд не ждёт решения — передавать решение не на что');
    }
    const problem = decisionProblem(decision, question.stopSign);
    if (problem !== undefined) {
      throw new WorkOrderError(problem);
    }
    const answer = decisionAnswer(decision, question.stopSign);
    if (decision.intent !== undefined && decision.intent.trim() !== '') {
      this.record.intent = decision.intent.trim();
    }
    this.record.lastDecision = {
      questionId: question.id,
      stopSign: question.stopSign,
      decision,
      answer,
    };
    this.record.pendingQuestion = null;
    this.record.state = 'running';
    return answer;
  }

  /** Переводит идущий запуск в «прерван» с причиной. */
  markInterrupted(reason: string): void {
    if (this.record.state !== 'running' && this.record.state !== 'awaiting_decision') {
      throw new WorkOrderError(
        `прервать можно выполняющийся или ожидающий Наряд; Наряд «${WORK_ORDER_STATE_TITLES[this.record.state]}»`,
      );
    }
    this.record.state = 'interrupted';
    this.record.outcomeReason = reason;
  }
}

/** Заголовки исхода — для отказов и моделей чтения. */
export function outcomeTitle(outcome: WorkOrderOutcome): string {
  if (outcome === 'accepted') return 'принято';
  if (outcome === 'rejected') return 'отклонено';
  return 'не доведено';
}

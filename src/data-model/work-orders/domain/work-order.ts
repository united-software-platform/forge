// Агрегат «Наряд» (D1–D8): заказ на выполнение Рабочего процесса изменения
// модели. Состояния — «создан», «выполняется», «ждёт решения», «завершён»,
// «прерван»; исход завершения — принято, отклонено, не доведено. Метод
// apply сворачивает события домена — их переводит переводчик вывода сеанса
// (D4); команды start, submitDecision, requestStop и markInterrupted
// проверяют инварианты здесь, в Домене. Ход запуска (D18) — журнал
// сообщений, работающие узлы, находки и перечень стоп-знаков; остановка
// вызвавшим (D19) — признак в записи, причину прерывания даёт событие
// выхода с признаком. Домен ничего не знает о файлах, сеансах и MCP.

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

/** Предел журнала сообщений и перечня находок в записи: 200 последних,
 *  более ранние читаются в журнале запуска (D18). */
export const RUN_TRACK_LIMIT = 200;

/** Работающий узел Рабочего процесса — LLM-агент на этапе; счётчик вызовов
 *  инструментов и последний инструмент обновляет node-progressed (D18). */
export interface NodeActivity {
  readonly instance: string;
  readonly agentName: string;
  readonly stage: string;
  toolCalls: number;
  lastTool: string | null;
}

/** Строка перечня стоп-знаков запуска: идентификатор вопроса, номер, попытка
 *  и передано ли решение; вопрос и отчёт остаются в строке — по ним
 *  инструмент стоп-знака отвечает и после решения (D17..D18). */
export interface StopSignEntry {
  readonly questionId: string;
  readonly stopSign: StopSignNumber;
  readonly attempt: number;
  readonly question: string;
  readonly report: string;
  decided: boolean;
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
  | { readonly type: 'finding-reported'; readonly finding: string }
  | { readonly type: 'node-started'; readonly instance: string; readonly agentName: string; readonly stage: string }
  | { readonly type: 'node-progressed'; readonly instance: string; readonly toolCalls: number; readonly lastTool: string | null }
  | { readonly type: 'node-settled'; readonly instance: string }
  | { readonly type: 'question-raised'; readonly questionId: string; readonly stopSign: StopSignNumber; readonly question: string; readonly report: string }
  | { readonly type: 'question-resolved'; readonly questionId: string; readonly answer: string }
  | { readonly type: 'run-completed'; readonly report: WorkOrderReport; readonly outcome: WorkOrderOutcome | undefined }
  | { readonly type: 'process-exited'; readonly code: number | null; readonly signal: string | null; readonly stopped?: boolean };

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
  /** Сообщения хода процесса — 200 последних (D18); полный журнал — в файле
   *  журнала запуска. */
  log: string[];
  /** Работающие узлы процесса — LLM-агенты на этапах (D18); узел уходит
   *  из перечня по node-settled. */
  activity: NodeActivity[];
  /** Находки запуска — 200 последних (D18). */
  findings: string[];
  /** Стоп-знаки текущего запуска: идентификатор, номер, попытка, вопрос,
   *  отчёт и отметка о решении (D18). */
  stopSigns: StopSignEntry[];
  /** Признак запроса остановки вызвавшим (D19): закрывает ожидающий вопрос
   *  для решений; процесс выходит с признаком остановки. */
  stopRequested: boolean;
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

/** Причина прерывания: запуск остановлен вызвавшим (D19). */
export const OUTCOME_STOPPED_BY_CALLER = 'остановлен вызвавшим';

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
      log: [],
      activity: [],
      findings: [],
      stopSigns: [],
      stopRequested: false,
      foldOffset: 0,
      lastSupervisorAt: null,
    });
  }

  /** Восстановление из записи каталога наряда; записи прежнего вида читаются
   *  — недостающие поля хода запуска получают пустые значения. */
  static fromRecord(record: WorkOrderRecord): WorkOrder {
    return new WorkOrder({
      ...record,
      passedStages: [...record.passedStages],
      log: [...(record.log ?? [])],
      activity: (record.activity ?? []).map((node) => ({ ...node })),
      findings: [...(record.findings ?? [])],
      stopSigns: (record.stopSigns ?? []).map((entry) => ({ ...entry })),
      stopRequested: record.stopRequested ?? false,
    });
  }

  /** Снимок записи — для сохранения и моделей чтения. */
  toRecord(): WorkOrderRecord {
    return {
      ...this.record,
      passedStages: [...this.record.passedStages],
      log: [...this.record.log],
      activity: this.record.activity.map((node) => ({ ...node })),
      findings: [...this.record.findings],
      stopSigns: this.record.stopSigns.map((entry) => ({ ...entry })),
    };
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
    this.record.log = [];
    this.record.activity = [];
    this.record.findings = [];
    this.record.stopSigns = [];
    this.record.stopRequested = false;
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
        this.record.log.push(event.message);
        if (this.record.log.length > RUN_TRACK_LIMIT) {
          this.record.log.splice(0, this.record.log.length - RUN_TRACK_LIMIT);
        }
        break;
      case 'stage-reported':
        this.record.attempt = event.attempt;
        this.record.passedStages.push({ attempt: event.attempt, stage: event.stage, result: event.result });
        break;
      case 'finding-reported':
        this.record.findings.push(event.finding);
        if (this.record.findings.length > RUN_TRACK_LIMIT) {
          this.record.findings.splice(0, this.record.findings.length - RUN_TRACK_LIMIT);
        }
        break;
      case 'node-started': {
        const rest = this.record.activity.filter((node) => node.instance !== event.instance);
        this.record.activity = [
          ...rest,
          { instance: event.instance, agentName: event.agentName, stage: event.stage, toolCalls: 0, lastTool: null },
        ];
        break;
      }
      case 'node-progressed': {
        const node = this.record.activity.find((candidate) => candidate.instance === event.instance);
        if (node !== undefined) {
          node.toolCalls = event.toolCalls;
          node.lastTool = event.lastTool;
        }
        break;
      }
      case 'node-settled':
        this.record.activity = this.record.activity.filter((node) => node.instance !== event.instance);
        break;
      case 'question-raised':
        this.record.pendingQuestion = {
          id: event.questionId,
          stopSign: event.stopSign,
          question: event.question,
          report: event.report,
        };
        this.record.stopSigns = [
          ...this.record.stopSigns,
          {
            questionId: event.questionId,
            stopSign: event.stopSign,
            attempt: this.record.attempt ?? 1,
            question: event.question,
            report: event.report,
            decided: false,
          },
        ];
        this.record.state = 'awaiting_decision';
        break;
      case 'question-resolved': {
        const entry = this.record.stopSigns.find((candidate) => candidate.questionId === event.questionId);
        if (entry !== undefined) {
          entry.decided = true;
        }
        if (this.record.pendingQuestion?.id === event.questionId) {
          this.record.pendingQuestion = null;
        }
        if (this.record.state === 'awaiting_decision') {
          this.record.state = 'running';
        }
        break;
      }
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
          this.record.outcomeReason = event.stopped === true ? OUTCOME_STOPPED_BY_CALLER : OUTCOME_NOT_RECEIVED;
        }
        break;
    }
  }

  /** Передаёт решение на ожидающий вопрос стоп-знака: инварианты — в Домене.
   *  Возвращает текст ответа, уходящий процессу дословно. */
  submitDecision(decision: WorkOrderDecision): string {
    if (this.record.stopRequested) {
      throw new WorkOrderError('Наряд остановлен вызвавшим — решение не принимается');
    }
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
    const entry = this.record.stopSigns.find((candidate) => candidate.questionId === question.id);
    if (entry !== undefined) {
      entry.decided = true;
    }
    this.record.pendingQuestion = null;
    this.record.state = 'running';
    return answer;
  }

  /** Запрос остановки вызвавшим (D19): только выполняющийся или ожидающий
   *  Наряд; закрывает ожидающий вопрос для решений и ставит признак —
   *  событие выхода с признаком остановки переведёт Наряд в «прерван». */
  requestStop(): void {
    const state = this.record.state;
    if (state !== 'running' && state !== 'awaiting_decision') {
      throw new WorkOrderError(
        `остановить можно выполняющийся или ожидающий Наряд; Наряд «${WORK_ORDER_STATE_TITLES[state]}»`,
      );
    }
    this.record.stopRequested = true;
    this.record.pendingQuestion = null;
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

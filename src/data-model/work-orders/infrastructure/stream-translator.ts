// Переводчик вывода сеанса ZCode — антикоррупционный слой (D4): единственный
// модуль, знающий формат строк stream-json сеанса и записей супервизора.
// Строка журнала переводится в событие домена, отметку записи супервизора
// или «нераспознано»; чтение не падает. Учтены только строки запуска Наряда:
// событие хода — по идентификатору запуска, уведомления — головного сеанса.
// Формат проверен на ZCode CLI 0.18.4.

import type { StopSignNumber, WorkOrderEvent, WorkOrderOutcome, WorkOrderReport } from '../domain/work-order.ts';
import type { TranslatedLine } from '../application/contracts.ts';

/** Контекст перевода: чьи строки учитываются. */
export interface TranslationContext {
  /** Идентификатор запуска Наряда; null — до строки run-launched. */
  readonly runId: string | null;
  /** Идентификатор головного сеанса — для уведомлений; null — любой. */
  readonly sessionId: string | null;
}

/** Заголовки заключения — первое предложение, исход по нему. */
const CONCLUSION_OUTCOMES: ReadonlyArray<readonly [string, WorkOrderOutcome]> = [
  ['Изменение модели принято', 'accepted'],
  ['Изменение модели отклонено', 'rejected'],
  ['Изменение модели не доведено', 'not_completed'],
];

/** Имя агента стоп-знака — «Стоп-знак N». */
const STOP_SIGN_NAME = /^Стоп-знак\s?(\d)$/;

interface ProgressLine {
  readonly type?: string;
  readonly sessionId?: string;
  readonly payload?: {
    readonly runId?: string;
    readonly eventType?: string;
    readonly payload?: unknown;
  };
}

interface TurnLine {
  readonly type?: string;
  readonly sessionId?: string;
  readonly payload?: {
    readonly originMeta?: {
      readonly workflowNotification?: {
        readonly kind?: string;
        readonly result?: string;
      };
    };
  };
}

interface SupervisorLine {
  readonly supervisor?: string;
  readonly ts?: number;
  readonly pid?: number;
  readonly sessionId?: string;
  readonly code?: number | null;
  readonly signal?: string | null;
}

function unrecognized(): TranslatedLine {
  return { unrecognized: true };
}

/** Отчёт запуска из строки итога: заключение и разделы. */
function parseReport(raw: unknown): WorkOrderReport | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const record = raw as Record<string, unknown>;
  const strings = (key: string): readonly string[] | undefined => {
    const value = record[key];
    if (value === undefined) return [];
    if (Array.isArray(value) && value.every((item) => typeof item === 'string')) return value as string[];
    return undefined;
  };
  if (typeof record.conclusion !== 'string') return undefined;
  const findings = strings('findings');
  const verified = strings('verified');
  const notCovered = strings('notCovered');
  if (findings === undefined || verified === undefined || notCovered === undefined) return undefined;
  return { conclusion: record.conclusion, findings, verified, notCovered };
}

/** Исход — по первому предложению заключения; нераспознанное — undefined. */
function conclusionOutcome(conclusion: string): WorkOrderOutcome | undefined {
  const firstSentence = conclusion.split('.')[0]?.trim() ?? '';
  for (const [header, outcome] of CONCLUSION_OUTCOMES) {
    if (firstSentence === header) {
      return outcome;
    }
  }
  return undefined;
}

/** Переводит строку журнала запуска; исключений не бросает. */
export function translateJournalLine(line: string, context: TranslationContext): TranslatedLine {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return unrecognized();
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return unrecognized();
  }

  // Записи супервизора: heartbeat, старт и выход процесса, снимок.
  const supervisor = parsed as SupervisorLine;
  if (typeof supervisor.supervisor === 'string') {
    const ts = typeof supervisor.ts === 'number' ? supervisor.ts : undefined;
    if (supervisor.supervisor === 'process-exit') {
      return {
        event: {
          type: 'process-exited',
          code: typeof supervisor.code === 'number' ? supervisor.code : null,
          signal: typeof supervisor.signal === 'string' ? supervisor.signal : null,
        },
        supervisorAt: ts,
      };
    }
    if (supervisor.supervisor === 'heartbeat' || supervisor.supervisor === 'process-started' || supervisor.supervisor === 'snapshot') {
      return ts === undefined ? unrecognized() : { supervisorAt: ts };
    }
    return unrecognized();
  }

  // Ход процесса: строки workflow.run.progress запуска Наряда.
  const progress = parsed as ProgressLine;
  if (progress.type === 'workflow.run.progress') {
    const payload = progress.payload;
    if (payload?.runId !== undefined && context.runId !== null && payload.runId !== context.runId) {
      return {}; // строка чужого запуска — пропускается
    }
    const inner = payload?.payload;
    const field = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
    switch (payload?.eventType) {
      case 'run-launched': {
        const names = (inner as { phaseNames?: unknown } | undefined)?.phaseNames;
        if (!Array.isArray(names) || !names.every((name) => typeof name === 'string')) {
          return unrecognized();
        }
        const parentSession = field((inner as { parentSessionId?: unknown } | undefined)?.parentSessionId);
        return {
          event: { type: 'run-launched', runId: payload.runId ?? '', stages: names as string[], sessionId: parentSession ?? null },
        };
      }
      case 'phase-entered': {
        const stage = field((inner as { name?: unknown } | undefined)?.name);
        return stage === undefined ? unrecognized() : { event: { type: 'stage-entered', stage } };
      }
      case 'log': {
        const message = field((inner as { message?: unknown } | undefined)?.message);
        return message === undefined ? unrecognized() : { event: { type: 'run-logged', message } };
      }
      case 'report': {
        const artifactId = field((inner as { artifactId?: unknown } | undefined)?.artifactId);
        const item = (inner as { item?: { attempt?: unknown; stage?: unknown; result?: unknown } } | undefined)?.item;
        if (artifactId !== 'attempts' || item === undefined) {
          return unrecognized();
        }
        const { attempt, stage, result } = item;
        if (typeof attempt !== 'number' || typeof stage !== 'string' || typeof result !== 'string') {
          return unrecognized();
        }
        return { event: { type: 'stage-reported', attempt, stage, result } };
      }
      case 'escalation-raised': {
        const detail = inner as { qid?: unknown; actorName?: unknown; question?: unknown; context?: unknown } | undefined;
        const qid = field(detail?.qid);
        const actorName = field(detail?.actorName);
        const question = field(detail?.question);
        const reportText = field(detail?.context);
        const match = actorName !== undefined ? STOP_SIGN_NAME.exec(actorName) : null;
        if (qid === undefined || match === null || question === undefined || reportText === undefined) {
          return unrecognized();
        }
        return {
          event: {
            type: 'question-raised',
            questionId: qid,
            stopSign: Number(match[1]) as StopSignNumber,
            question,
            report: reportText,
          },
        };
      }
      case 'escalation-resolved': {
        const detail = inner as { qid?: unknown; answer?: unknown } | undefined;
        const qid = field(detail?.qid);
        const answer = field(detail?.answer);
        if (qid === undefined || answer === undefined) {
          return unrecognized();
        }
        return { event: { type: 'question-resolved', questionId: qid, answer } };
      }
      default:
        return unrecognized();
    }
  }

  // Уведомления головному LLM-агенту: итог — turn.started с terminal.
  const turn = parsed as TurnLine;
  if (turn.type === 'turn.started') {
    const notification = turn.payload?.originMeta?.workflowNotification;
    if (notification?.kind !== 'terminal') {
      return {}; // пробуждающие уведомления — не ход процесса
    }
    if (context.sessionId !== null && turn.sessionId !== context.sessionId) {
      return {};
    }
    let reportRaw: unknown;
    try {
      reportRaw = JSON.parse(notification.result ?? '');
    } catch {
      return unrecognized();
    }
    const report = parseReport(reportRaw);
    if (report === undefined) {
      return unrecognized();
    }
    return { event: { type: 'run-completed', report, outcome: conclusionOutcome(report.conclusion) } };
  }

  return unrecognized();
}

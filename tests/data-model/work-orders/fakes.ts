// Подставные порты Приложения «Наряда» для тестов сценариев: хранилище
// и репозиторий записей в памяти с той же семантикой редакций, журнал
// в памяти (смещение — число свёрнутых строк), часы, идентификаторы,
// запуск супервизора, сигнал решения, читатель файлов стоп-знака
// и сигнал остановки.

import type { WorkOrder } from '../../../src/data-model/work-orders/domain/work-order.ts';
import type { WorkOrderRecord } from '../../../src/data-model/work-orders/domain/work-order.ts';
import type { StopSignFile, WorkOrderRepository } from '../../../src/data-model/work-orders/domain/work-order-repository.ts';
import type {
  DecisionSignal,
  JournalReader,
  JournalTail,
  StopSignFilesReader,
  StopSignal,
  SupervisorLauncher,
  TranslatedLine,
  WorkOrderClock,
  WorkOrderIdGenerator,
  WorkOrderStore,
} from '../../../src/data-model/work-orders/application/contracts.ts';
import { WorkOrderRevisionConflict } from '../../../src/data-model/work-orders/application/contracts.ts';

/** Хранилище и репозиторий в памяти: запись целиком, редакция сверяется. */
export class MemoryWorkOrderFiles implements WorkOrderStore, WorkOrderRepository {
  readonly records = new Map<string, WorkOrderRecord>();
  /** Число отказов по конфликту редакций перед успешной записью. */
  conflictsBeforeSave = 0;

  async list(): Promise<readonly WorkOrderRecord[]> {
    return [...this.records.values()];
  }

  async load(id: string): Promise<WorkOrderRecord | undefined> {
    return this.records.get(id);
  }

  async save(order: WorkOrder): Promise<void> {
    const existing = this.records.get(order.id);
    if (this.conflictsBeforeSave > 0) {
      this.conflictsBeforeSave -= 1;
      throw new WorkOrderRevisionConflict(`редакция ${order.revision} конфликтует с ${existing?.revision ?? 0}`);
    }
    if (existing !== undefined && existing.revision !== order.revision) {
      throw new WorkOrderRevisionConflict(`редакция ${order.revision} конфликтует с ${existing.revision}`);
    }
    const record = order.toRecord();
    const revision = record.revision + 1;
    this.records.set(order.id, { ...record, revision });
    order.adoptRevision(revision);
  }
}

/** Журнал запусков в памяти: смещение — число уже свёрнутых строк. */
export class MemoryJournal implements JournalReader {
  readonly runs = new Map<string, TranslatedLine[]>();
  readonly readLog: { workOrderId: string; runNumber: number; offset: number }[] = [];

  lines(workOrderId: string, runNumber: number): TranslatedLine[] {
    const key = `${workOrderId}#${runNumber}`;
    let lines = this.runs.get(key);
    if (lines === undefined) {
      lines = [];
      this.runs.set(key, lines);
    }
    return lines;
  }

  async read(record: WorkOrderRecord): Promise<JournalTail> {
    this.readLog.push({ workOrderId: record.id, runNumber: record.runNumber, offset: record.foldOffset });
    const lines = this.lines(record.id, record.runNumber);
    return { records: lines.slice(record.foldOffset), endOffset: lines.length };
  }
}

/** Часы с устанавливаемым моментом. */
export class FakeClock implements WorkOrderClock {
  current: Date;

  constructor(iso = '2026-12-10T12:00:00Z') {
    this.current = new Date(iso);
  }

  now(): Date {
    return this.current;
  }

  advance(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  }
}

/** Идентификаторы по возрастанию: wo-1, wo-2, … */
export class SequentialIds implements WorkOrderIdGenerator {
  private counter = 0;

  next(): string {
    this.counter += 1;
    return `wo-${this.counter}`;
  }
}

/** Подставной запуск супервизора: запоминает записи, отвечает сеансом. */
export class StubLauncher implements SupervisorLauncher {
  readonly launched: WorkOrderRecord[] = [];
  sessionId = 'session-1';
  failWith: Error | undefined;

  async launch(order: WorkOrderRecord): Promise<{ sessionId: string }> {
    if (this.failWith !== undefined) {
      throw this.failWith;
    }
    this.launched.push(order);
    return { sessionId: this.sessionId };
  }
}

/** Подставной сигнал решения: запоминает ответы, сконфигурирован реакциями. */
export class StubDecisionSignal implements DecisionSignal {
  readonly submitted: { workOrderId: string; runNumber: number; questionId: string; answer: string }[] = [];
  takenResult = true;
  waitingResult = false;

  async submit(workOrderId: string, runNumber: number, questionId: string, answer: string): Promise<void> {
    this.submitted.push({ workOrderId, runNumber, questionId, answer });
  }

  async awaitTaken(): Promise<boolean> {
    return this.takenResult;
  }

  async sessionWaiting(): Promise<boolean> {
    return this.waitingResult;
  }
}

/** Подставной читатель файлов стоп-знака: снимки по идентификатору вопроса,
 *  неизвестный вопрос и заданный отказ — отказы. */
export class StubStopSignFiles implements StopSignFilesReader {
  readonly snapshots = new Map<string, { draft: StopSignFile[]; applyData: StopSignFile[] }>();
  readonly readLog: { workOrderId: string; runNumber: number; questionId: string }[] = [];
  refusedReason: string | undefined;

  async read(input: {
    readonly workOrderId: string;
    readonly runNumber: number;
    readonly questionId: string;
  }): Promise<
    | { readonly status: 'files'; readonly draft: readonly StopSignFile[]; readonly applyData: readonly StopSignFile[] }
    | { readonly status: 'refused'; readonly reason: string }
  > {
    this.readLog.push({ workOrderId: input.workOrderId, runNumber: input.runNumber, questionId: input.questionId });
    if (this.refusedReason !== undefined) {
      return { status: 'refused', reason: this.refusedReason };
    }
    const snapshot = this.snapshots.get(input.questionId);
    if (snapshot === undefined) {
      return { status: 'refused', reason: `снимок стоп-знака не сделан: ${input.questionId}` };
    }
    return { status: 'files', draft: snapshot.draft, applyData: snapshot.applyData };
  }
}

/** Подставной сигнал остановки: запоминает поданные сигналы, выход —
 *  по конфигурации. */
export class StubStopSignal implements StopSignal {
  readonly requested: { workOrderId: string; runNumber: number }[] = [];
  exitedResult = false;

  async request(workOrderId: string, runNumber: number): Promise<void> {
    this.requested.push({ workOrderId, runNumber });
  }

  async awaitExited(): Promise<boolean> {
    return this.exitedResult;
  }
}

/** Быстрая настройка зависимостей сценариев: интервалы опроса — миллисекунды теста. */
export interface ScenarioHarness {
  readonly files: MemoryWorkOrderFiles;
  readonly journal: MemoryJournal;
  readonly clock: FakeClock;
  readonly ids: SequentialIds;
  readonly launcher: StubLauncher;
  readonly signal: StubDecisionSignal;
}

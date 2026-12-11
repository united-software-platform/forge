// Сценарий «Прочитать стоп-знак» (D15..D17): материал стоп-знака дословно —
// вопрос, отчёт, признак ожидания сеансом, решение и ответ, если они были,
// и файлы — черновик на каждом стоп-знаке, Данные наката на стоп-знаках
// 2 и 3, с содержимым и контрольными суммами. Без идентификатора вопроса —
// ожидающий стоп-знак, а если Наряд не ждёт решения — последний стоп-знак
// текущего запуска. Снимок сделан в момент вопроса и не меняется после
// решения — принятие идёт на фиксированных файлах.

import type { WorkOrderStopSignView } from '../domain/work-order-repository.ts';
import type { DecisionSignal, StopSignFilesReader } from './contracts.ts';
import type { StateRefresher } from './state-refresher.ts';

export type GetWorkOrderStopSignOutput =
  | { readonly status: 'view'; readonly view: WorkOrderStopSignView }
  | { readonly status: 'not-found'; readonly reason: string }
  | { readonly status: 'refused'; readonly reason: string };

export interface GetWorkOrderStopSignDeps {
  readonly refresher: StateRefresher;
  readonly files: StopSignFilesReader;
  readonly signal: DecisionSignal;
}

export interface GetWorkOrderStopSignInput {
  readonly workOrderId: string;
  readonly questionId?: string;
}

export class GetWorkOrderStopSignUseCase {
  private readonly deps: GetWorkOrderStopSignDeps;

  constructor(deps: GetWorkOrderStopSignDeps) {
    this.deps = deps;
  }

  async execute(input: GetWorkOrderStopSignInput): Promise<GetWorkOrderStopSignOutput> {
    const { order } = await this.deps.refresher.refresh(input.workOrderId);
    if (order === undefined) {
      return { status: 'not-found', reason: `Наряда нет: ${input.workOrderId}` };
    }
    const record = order.toRecord();

    // Строка стоп-знака: по идентификатору; без него — ожидающий,
    // иначе последний стоп-знак текущего запуска.
    let entry:
      | { readonly questionId: string; readonly stopSign: 1 | 2 | 3; readonly attempt: number; readonly question: string; readonly report: string; decided: boolean }
      | undefined;
    if (input.questionId !== undefined) {
      entry = record.stopSigns.find((candidate) => candidate.questionId === input.questionId);
      if (entry === undefined) {
        return { status: 'refused', reason: `вопроса ${input.questionId} в текущем запуске нет` };
      }
    } else if (record.pendingQuestion !== null) {
      const pendingId = record.pendingQuestion.id;
      entry = record.stopSigns.find((candidate) => candidate.questionId === pendingId);
      if (entry === undefined) {
        return { status: 'refused', reason: `вопроса ${pendingId} в перечне стоп-знаков нет` };
      }
    } else if (record.stopSigns.length > 0) {
      entry = record.stopSigns[record.stopSigns.length - 1];
    } else {
      return { status: 'refused', reason: 'в текущем запуске не было стоп-знаков' };
    }

    const read = await this.deps.files.read({
      workOrderId: order.id,
      runNumber: record.runNumber,
      questionId: entry.questionId,
    });
    if (read.status === 'refused') {
      return { status: 'refused', reason: read.reason };
    }

    // Признак ожидания — только для ожидающего вопроса этого стоп-знака.
    const sessionWaiting =
      record.pendingQuestion?.id === entry.questionId
        ? await this.deps.signal.sessionWaiting(order.id, record.runNumber, entry.questionId)
        : false;
    const lastDecision = record.lastDecision;

    const view: WorkOrderStopSignView = {
      questionId: entry.questionId,
      stopSign: entry.stopSign,
      attempt: entry.attempt,
      question: entry.question,
      report: entry.report,
      sessionWaiting,
      decision:
        lastDecision !== null && lastDecision.questionId === entry.questionId ? lastDecision : null,
      draft: read.draft,
      applyData: read.applyData,
    };
    return { status: 'view', view };
  }
}

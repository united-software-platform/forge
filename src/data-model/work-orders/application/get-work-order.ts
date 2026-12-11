// Сценарий «Прочитать состояние» (D2..D4): состояние Наряда восстанавливается
// дочитыванием журнала и возвращается моделью чтения — положение выполнения,
// текущие этап и попытка, пройденные этапы с результатами, ожидающий
// стоп-знак с отчётом и признаком, ждёт ли сеанс, идентификаторы запуска,
// данные решения, отчёт после завершения и ход запуска (D18): сообщения,
// работающие узлы, находки и перечень стоп-знаков.

import { WORK_ORDER_STATE_TITLES } from '../domain/work-order.ts';
import type { WorkOrderView } from '../domain/work-order-repository.ts';
import type { DecisionSignal } from './contracts.ts';
import type { StateRefresher } from './state-refresher.ts';

export type GetWorkOrderOutput =
  | { readonly status: 'view'; readonly view: WorkOrderView }
  | { readonly status: 'not-found'; readonly reason: string };

export interface GetWorkOrderDeps {
  readonly refresher: StateRefresher;
  readonly signal: DecisionSignal;
}

export interface GetWorkOrderInput {
  readonly workOrderId: string;
}

export class GetWorkOrderUseCase {
  private readonly deps: GetWorkOrderDeps;

  constructor(deps: GetWorkOrderDeps) {
    this.deps = deps;
  }

  async execute(input: GetWorkOrderInput): Promise<GetWorkOrderOutput> {
    const { order, unrecognizedLines } = await this.deps.refresher.refresh(input.workOrderId);
    if (order === undefined) {
      return { status: 'not-found', reason: `Наряда нет: ${input.workOrderId}` };
    }

    const record = order.toRecord();
    const pendingQuestion =
      record.pendingQuestion === null
        ? null
        : {
            ...record.pendingQuestion,
            sessionWaiting: await this.deps.signal.sessionWaiting(
              record.id,
              record.runNumber,
              record.pendingQuestion.id,
            ),
          };

    const view: WorkOrderView = {
      id: record.id,
      state: record.state,
      stateTitle: WORK_ORDER_STATE_TITLES[record.state],
      intent: record.intent,
      arguments: record.arguments,
      runNumber: record.runNumber,
      sessionId: record.sessionId,
      harnessRunId: record.harnessRunId,
      stageNames: record.stageNames,
      stage: record.stage,
      attempt: record.attempt,
      passedStages: record.passedStages,
      pendingQuestion,
      lastDecision: record.lastDecision,
      outcome: record.outcome,
      outcomeReason: record.outcomeReason,
      report: record.report,
      log: record.log,
      activity: record.activity,
      findings: record.findings,
      stopSigns: record.stopSigns.map((entry) => ({
        questionId: entry.questionId,
        stopSign: entry.stopSign,
        attempt: entry.attempt,
        decided: entry.decided,
      })),
      unrecognizedLines,
    };
    return { status: 'view', view };
  }
}

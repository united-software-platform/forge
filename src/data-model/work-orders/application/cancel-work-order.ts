// Сценарий «Остановить Наряд» (D19): остановка только для выполняющегося
// и ожидающего Наряда — инвариант и причина отказа из Домена. Сценарий
// ставит признак остановки — Домен закрывает ожидающий вопрос для решений,
// — подаёт сигнал и ждёт до предела выхода сеанса. Вышел — Наряд «прерван»
// с причиной «остановлен вызвавшим»; не вышел — остановка ещё идёт,
// состояние придёт следующим чтением. Файлы стоп-знака остаются читаемыми.

import { WorkOrderError, WORK_ORDER_STATE_TITLES } from '../domain/work-order.ts';
import type { WorkOrderState } from '../domain/work-order.ts';
import type { WorkOrderRepository } from '../domain/work-order-repository.ts';
import type { StopSignal } from './contracts.ts';
import type { StateRefresher } from './state-refresher.ts';

export type CancelWorkOrderOutput =
  | { readonly status: 'stopped'; readonly state: WorkOrderState; readonly stateTitle: string; readonly reason: string | null }
  | { readonly status: 'stopping'; readonly state: WorkOrderState; readonly stateTitle: string }
  | { readonly status: 'not-found'; readonly reason: string }
  | { readonly status: 'refused'; readonly reason: string };

export interface CancelWorkOrderDeps {
  readonly refresher: StateRefresher;
  readonly repository: WorkOrderRepository;
  readonly signal: StopSignal;
  /** Ожидание выхода сеанса после сигнала остановки (D19). */
  readonly exitTimeoutMs: number;
}

export interface CancelWorkOrderInput {
  readonly workOrderId: string;
}

export class CancelWorkOrderUseCase {
  private readonly deps: CancelWorkOrderDeps;

  constructor(deps: CancelWorkOrderDeps) {
    this.deps = deps;
  }

  async execute(input: CancelWorkOrderInput): Promise<CancelWorkOrderOutput> {
    const { order } = await this.deps.refresher.refresh(input.workOrderId);
    if (order === undefined) {
      return { status: 'not-found', reason: `Наряда нет: ${input.workOrderId}` };
    }

    try {
      order.requestStop();
    } catch (error) {
      if (error instanceof WorkOrderError) {
        return { status: 'refused', reason: error.message };
      }
      throw error;
    }
    await this.deps.repository.save(order);

    const runNumber = order.runNumber;
    await this.deps.signal.request(input.workOrderId, runNumber);
    const exited = await this.deps.signal.awaitExited(input.workOrderId, runNumber, this.deps.exitTimeoutMs);

    const { order: fresh } = await this.deps.refresher.refresh(input.workOrderId);
    const record = fresh?.toRecord();
    if (record === undefined) {
      return { status: 'not-found', reason: `Наряда нет: ${input.workOrderId}` };
    }
    if (exited) {
      return {
        status: 'stopped',
        state: record.state,
        stateTitle: WORK_ORDER_STATE_TITLES[record.state],
        reason: record.outcomeReason,
      };
    }
    return { status: 'stopping', state: record.state, stateTitle: WORK_ORDER_STATE_TITLES[record.state] };
  }
}

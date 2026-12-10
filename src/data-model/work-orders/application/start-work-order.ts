// Сценарий «Запустить Наряд» (D8..D9): пока другой Наряд выполняется или
// ждёт решения с живым супервизором — отказ с именем этого Наряда; умерший
// запуск переводится в «прерван» и не мешает. Новый запуск получает новый
// номер; идентификатор запуска ожидается до предела — сеанс, вышедший
// раньше, возвращает ошибку сразу.

import { WORK_ORDER_STATE_TITLES, WorkOrderError } from '../domain/work-order.ts';
import type { WorkOrderRepository } from '../domain/work-order-repository.ts';
import type { SupervisorLauncher, WorkOrderStore } from './contracts.ts';
import type { StateRefresher } from './state-refresher.ts';

export type StartWorkOrderOutput =
  | { readonly status: 'started'; readonly sessionId: string; readonly harnessRunId: string | null }
  | { readonly status: 'refused'; readonly reason: string };

export interface StartWorkOrderDeps {
  readonly store: WorkOrderStore;
  readonly repository: WorkOrderRepository;
  readonly refresher: StateRefresher;
  readonly launcher: SupervisorLauncher;
  /** Ожидание идентификатора запуска (D9). */
  readonly runIdTimeoutMs: number;
  /** Пауза между дочитываниями журнала. */
  readonly pollIntervalMs: number;
}

export interface StartWorkOrderInput {
  readonly workOrderId: string;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class StartWorkOrderUseCase {
  private readonly deps: StartWorkOrderDeps;

  constructor(deps: StartWorkOrderDeps) {
    this.deps = deps;
  }

  async execute(input: StartWorkOrderInput): Promise<StartWorkOrderOutput> {
    // Один выполняющийся Наряд (D8): мешают только незавершённые записи —
    // их состояние дочитывается, умерший запуск переходит в «прерван».
    for (const record of await this.deps.store.list()) {
      if (record.id === input.workOrderId) continue;
      if (record.state !== 'running' && record.state !== 'awaiting_decision') continue;
      const { order: other } = await this.deps.refresher.refresh(record.id);
      if (other !== undefined && (other.state === 'running' || other.state === 'awaiting_decision')) {
        return {
          status: 'refused',
          reason: `уже выполняется Наряд ${other.id} — «${WORK_ORDER_STATE_TITLES[other.state]}»`,
        };
      }
    }

    const { order } = await this.deps.refresher.refresh(input.workOrderId);
    if (order === undefined) {
      return { status: 'refused', reason: `Наряда нет: ${input.workOrderId}` };
    }

    try {
      order.start();
    } catch (error) {
      if (error instanceof WorkOrderError) {
        return { status: 'refused', reason: error.message };
      }
      throw error;
    }
    await this.deps.repository.save(order);

    const { sessionId } = await this.deps.launcher.launch(order.toRecord());
    order.noteSession(sessionId);
    await this.deps.repository.save(order);

    // Идентификатор запуска — строка run-launched; до неё головной LLM-агент
    // читает навык харнеса, поэтому ждём с пределом (D9) по реальному времени —
    // часы порта стоят на моменте свёртки и ход ожидания не отсчитывают.
    const deadline = Date.now() + this.deps.runIdTimeoutMs;
    for (;;) {
      const { order: fresh } = await this.deps.refresher.refresh(input.workOrderId);
      const record = fresh?.toRecord();
      if (record === undefined) {
        return { status: 'refused', reason: `запись Наряда исчезла: ${input.workOrderId}` };
      }
      if (record.harnessRunId !== null) {
        return { status: 'started', sessionId, harnessRunId: record.harnessRunId };
      }
      if (record.state === 'interrupted') {
        return {
          status: 'refused',
          reason: `сеанс вышел до запуска Рабочего процесса: ${record.outcomeReason ?? 'без причины'}`,
        };
      }
      if (Date.now() >= deadline) {
        return { status: 'started', sessionId, harnessRunId: null };
      }
      await delay(this.deps.pollIntervalMs);
    }
  }
}

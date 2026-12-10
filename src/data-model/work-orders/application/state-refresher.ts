// Дочитывание состояния Наряда (D3): запись каталога, журнал запуска
// со смещения свёртки, события — к записи. Прерывание распознаётся здесь:
// процесс вышел без итога (событие process-exited), супервизор не писал
// дольше 90 секунд, исход заключения не распознан (событие run-completed
// без исхода). Обновлённая запись сохраняется; конфликт редакций — повтор
// свёртки по свежей записи.

import { WorkOrder } from '../domain/work-order.ts';
import type { WorkOrderRepository } from '../domain/work-order-repository.ts';
import type { JournalReader, WorkOrderClock, WorkOrderStore } from './contracts.ts';
import { WorkOrderRevisionConflict } from './contracts.ts';

/** Супервизор пишет запись не реже чем каждые 30 секунд; молчание дольше
 *  90 секунд — запуск умер (D3). */
const SUPERVISOR_SILENCE_MS = 90_000;

/** Предел повторов свёртки при конфликте редакций. */
const FOLD_RETRIES = 3;

export interface RefreshResult {
  /** undefined — Наряда нет. */
  readonly order: WorkOrder | undefined;
  /** Нераспознанные строки этого дочитывания — показываются в состоянии. */
  readonly unrecognizedLines: number;
}

export interface StateRefresherDeps {
  readonly store: WorkOrderStore;
  readonly repository: WorkOrderRepository;
  readonly journal: JournalReader;
  readonly clock: WorkOrderClock;
}

export class StateRefresher {
  private readonly deps: StateRefresherDeps;

  constructor(deps: StateRefresherDeps) {
    this.deps = deps;
  }

  async refresh(workOrderId: string): Promise<RefreshResult> {
    for (let attempt = 0; ; attempt += 1) {
      const record = await this.deps.store.load(workOrderId);
      if (record === undefined) {
        return { order: undefined, unrecognizedLines: 0 };
      }
      const order = WorkOrder.fromRecord(record);
      const unrecognized = await this.fold(order);
      try {
        await this.deps.repository.save(order);
      } catch (error) {
        if (error instanceof WorkOrderRevisionConflict && attempt < FOLD_RETRIES) {
          continue;
        }
        throw error;
      }
      return { order, unrecognizedLines: unrecognized };
    }
  }

  /** Одна свёртка: дочитать журнал, применить события, распознать молчание
   *  супервизора и сдвинуть точку свёртки. Возвращает число нераспознанных
   *  строк этого дочитывания. */
  private async fold(order: WorkOrder): Promise<number> {
    const record = order.toRecord();
    const tail = await this.deps.journal.read(record);
    let lastSupervisorAt = record.lastSupervisorAt;
    let unrecognized = 0;
    for (const line of tail.records) {
      if (line.event !== undefined) {
        order.apply(line.event);
      }
      if (line.supervisorAt !== undefined) {
        lastSupervisorAt = Math.max(lastSupervisorAt ?? 0, line.supervisorAt);
      }
      if (line.unrecognized === true) {
        unrecognized += 1;
      }
    }

    const state = order.state;
    if (
      (state === 'running' || state === 'awaiting_decision') &&
      lastSupervisorAt !== null &&
      this.deps.clock.now().getTime() - lastSupervisorAt > SUPERVISOR_SILENCE_MS
    ) {
      order.markInterrupted('супервизор не писал в журнал дольше 90 с');
    }

    order.advanceFold(tail.endOffset, lastSupervisorAt);
    return unrecognized;
  }
}

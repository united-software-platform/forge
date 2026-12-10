// Сценарий «Получить результат» (D14): принятый Наряд отдаёт комплект Данных
// наката — экспортёр собирает его из снимка запуска один раз и записывает
// в каталог внутри разрешённых корней со сверкой контрольных сумм, без
// каталога — текстовые файлы в ответе. Отклонённый и не доведённый — исход
// и причина без комплекта; выполняющийся — состояние.

import { WORK_ORDER_STATE_TITLES, outcomeTitle } from '../domain/work-order.ts';
import type { KitExporter, WorkOrderKit } from './contracts.ts';
import type { StateRefresher } from './state-refresher.ts';

export type GetWorkOrderResultOutput =
  | { readonly status: 'kit'; readonly kit: WorkOrderKit }
  | { readonly status: 'outcome'; readonly outcomeTitle: string; readonly outcomeReason: string | null }
  | { readonly status: 'state'; readonly stateTitle: string }
  | { readonly status: 'not-found'; readonly reason: string }
  | { readonly status: 'refused'; readonly reason: string };

export interface GetWorkOrderResultDeps {
  readonly refresher: StateRefresher;
  readonly kitExporter: KitExporter;
  /** Корни, в которые разрешено записывать комплект (D13). */
  readonly destRoots: readonly string[];
}

export interface GetWorkOrderResultInput {
  readonly workOrderId: string;
  /** Каталог комплекта на диске клиента; без каталога — текстом в ответе. */
  readonly dest?: string;
}

export class GetWorkOrderResultUseCase {
  private readonly deps: GetWorkOrderResultDeps;

  constructor(deps: GetWorkOrderResultDeps) {
    this.deps = deps;
  }

  async execute(input: GetWorkOrderResultInput): Promise<GetWorkOrderResultOutput> {
    const { order } = await this.deps.refresher.refresh(input.workOrderId);
    if (order === undefined) {
      return { status: 'not-found', reason: `Наряда нет: ${input.workOrderId}` };
    }

    if (order.state !== 'finished' || order.outcome !== 'accepted') {
      const record = order.toRecord();
      if (order.state === 'finished' && order.outcome !== null) {
        return {
          status: 'outcome',
          outcomeTitle: outcomeTitle(order.outcome),
          outcomeReason: record.outcomeReason,
        };
      }
      return { status: 'state', stateTitle: WORK_ORDER_STATE_TITLES[order.state] };
    }

    const exported = await this.deps.kitExporter.export({
      workOrderId: order.id,
      runNumber: order.runNumber,
      dest: input.dest ?? undefined,
      destRoots: this.deps.destRoots,
    });
    if (exported.status === 'refused') {
      return { status: 'refused', reason: exported.reason };
    }
    return { status: 'kit', kit: exported.kit };
  }
}

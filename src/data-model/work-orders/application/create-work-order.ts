// Сценарий «Создать Наряд»: Намерение и аргументы запуска проверяются
// правилами Домена — неизвестный аргумент и значение вне правила
// отвергаются с именем; новый Наряд в состоянии «создан» сохраняется
// в каталог, клиенту возвращается идентификатор.

import { WorkOrder } from '../domain/work-order.ts';
import type { WorkOrderRepository } from '../domain/work-order-repository.ts';
import { resolveLaunchArguments } from '../domain/launch-arguments.ts';
import type { WorkOrderIdGenerator, WorkOrderStore } from './contracts.ts';

export type CreateWorkOrderOutput =
  | { readonly status: 'created'; readonly id: string }
  | { readonly status: 'refused'; readonly reason: string };

export interface CreateWorkOrderDeps {
  readonly store: WorkOrderStore;
  readonly repository: WorkOrderRepository;
  readonly ids: WorkOrderIdGenerator;
}

export interface CreateWorkOrderInput {
  readonly intent: unknown;
  readonly arguments: Readonly<Record<string, unknown>>;
}

export class CreateWorkOrderUseCase {
  private readonly deps: CreateWorkOrderDeps;

  constructor(deps: CreateWorkOrderDeps) {
    this.deps = deps;
  }

  async execute(input: CreateWorkOrderInput): Promise<CreateWorkOrderOutput> {
    const resolved = resolveLaunchArguments(input.intent, input.arguments);
    if ('problem' in resolved) {
      return { status: 'refused', reason: resolved.problem };
    }

    const id = this.deps.ids.next();
    if ((await this.deps.store.load(id)) !== undefined) {
      return { status: 'refused', reason: `идентификатор Наряда занят: ${id}` };
    }

    await this.deps.repository.save(WorkOrder.create(id, resolved.intent, resolved.arguments));
    return { status: 'created', id };
  }
}

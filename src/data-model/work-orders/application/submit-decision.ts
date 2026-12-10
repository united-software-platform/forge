// Сценарий «Передать решение» (D7): решение принимается только для Наряда,
// который ждёт решения, и только его вопроса — инварианты проверяет Домен
// по номеру стоп-знака. Ответ записывается сигналом решения и уходит
// процессу дословно; сценарий ждёт до предела, что процесс забрал решение,
// иначе возвращает признак «не забрано».

import { WorkOrderError } from '../domain/work-order.ts';
import type { WorkOrderDecision } from '../domain/work-order.ts';
import type { WorkOrderRepository } from '../domain/work-order-repository.ts';
import type { DecisionSignal } from './contracts.ts';
import type { StateRefresher } from './state-refresher.ts';

export type SubmitDecisionOutput =
  | { readonly status: 'submitted'; readonly answer: string; readonly taken: boolean }
  | { readonly status: 'refused'; readonly reason: string };

export interface SubmitDecisionDeps {
  readonly repository: WorkOrderRepository;
  readonly refresher: StateRefresher;
  readonly signal: DecisionSignal;
  /** Ожидание, что процесс забрал решение (D7). */
  readonly takenTimeoutMs: number;
}

export interface SubmitDecisionInput {
  readonly workOrderId: string;
  readonly decision: WorkOrderDecision;
}

export class SubmitDecisionUseCase {
  private readonly deps: SubmitDecisionDeps;

  constructor(deps: SubmitDecisionDeps) {
    this.deps = deps;
  }

  async execute(input: SubmitDecisionInput): Promise<SubmitDecisionOutput> {
    const { order } = await this.deps.refresher.refresh(input.workOrderId);
    if (order === undefined) {
      return { status: 'refused', reason: `Наряда нет: ${input.workOrderId}` };
    }

    const question = order.pendingQuestion;
    if (question === null) {
      return { status: 'refused', reason: 'Наряд не ждёт решения — передавать решение не на что' };
    }

    let answer: string;
    try {
      answer = order.submitDecision(input.decision);
    } catch (error) {
      if (error instanceof WorkOrderError) {
        return { status: 'refused', reason: error.message };
      }
      throw error;
    }
    await this.deps.repository.save(order);

    await this.deps.signal.submit(input.workOrderId, order.runNumber, question.id, answer);
    const taken = await this.deps.signal.awaitTaken(
      input.workOrderId,
      order.runNumber,
      question.id,
      this.deps.takenTimeoutMs,
    );
    return { status: 'submitted', answer, taken };
  }
}

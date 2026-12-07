// Адаптер порта Сверки 1: проверку черновика выполняет контекст «Сверка»
// через свой публичный вход — формирование только вызывает её [DDD-005].

import type { DraftCheckResult, DraftValidator } from '../application/contracts.ts';
import { createDraftChecker } from '../../verification/index.ts';

export class DraftValidatorAdapter implements DraftValidator {
  private readonly checker: ReturnType<typeof createDraftChecker>;

  constructor(projectDir: string) {
    this.checker = createDraftChecker(projectDir);
  }

  check(): Promise<DraftCheckResult> {
    return this.checker.execute();
  }
}

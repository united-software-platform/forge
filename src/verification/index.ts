// Публичный вход контекста «Сверка»: контракт результата и фабрика Сверки 1,
// контракты Сверки 3. Импорт внутренних файлов контекста из другого контекста
// запрещён — только отсюда.

export type { DraftCheckResult } from './application/contracts.ts';
export { CheckDraftUseCase } from './application/check-draft.ts';
export type {
  DraftCompiler,
  DraftCompilation,
  DraftModuleReader,
  DraftRules,
  VerificationTarget,
  PostgresqlConnection,
  OpensearchConnection,
  TargetConnection,
  VerificationInput,
  VerificationOutput,
  DraftImageBuilder,
  TargetSchemaReader,
  ReportWriter,
} from './application/contracts.ts';

import { CheckDraftUseCase } from './application/check-draft.ts';
import {
  BufDraftCompiler,
  FsDraftModuleReader,
  OwnerDraftRules,
} from './infrastructure/draft-checker.ts';

/** Проверка черновика каталога моделируемого проекта — Сверка 1. */
export function createDraftChecker(projectDir: string): CheckDraftUseCase {
  return new CheckDraftUseCase({
    module: new FsDraftModuleReader(projectDir),
    compiler: new BufDraftCompiler(projectDir),
    rules: new OwnerDraftRules(),
  });
}

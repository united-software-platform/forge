// Сценарий Сверки 1 — проверка черновика [CLAR-007..008]: пустой модуль —
// пустой результат; компиляция модуля — lint и сборка дескрипторов; правила
// формата владельца — модель из источника. Нарушения компиляции и правил
// возвращаются как есть: префикс proto/ добавляет реализация правил.

import type {
  DraftCheckResult,
  DraftCompiler,
  DraftModuleReader,
  DraftRules,
} from './contracts.ts';

export class CheckDraftUseCase {
  private readonly module: DraftModuleReader;
  private readonly compiler: DraftCompiler;
  private readonly rules: DraftRules;

  constructor(deps: {
    readonly module: DraftModuleReader;
    readonly compiler: DraftCompiler;
    readonly rules: DraftRules;
  }) {
    this.module = deps.module;
    this.compiler = deps.compiler;
    this.rules = deps.rules;
  }

  async execute(): Promise<DraftCheckResult> {
    if (await this.module.isEmpty()) {
      return { kind: 'empty' };
    }

    const compilation = await this.compiler.compile();
    if (compilation.kind === 'invalid') {
      return { kind: 'invalid', violations: compilation.violations };
    }

    const { model, violations } = this.rules.check(compilation.source);
    if (violations.length > 0) {
      return { kind: 'invalid', violations };
    }
    return { kind: 'valid', model, source: compilation.source };
  }
}

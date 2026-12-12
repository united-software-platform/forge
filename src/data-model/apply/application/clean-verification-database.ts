// Сценарий использования «Очистка Проверочной базы данных» — одно действие
// execute [CLAR-008]: удаление базы и индексов с префиксом и проверка, что
// созданного не осталось. Оставшееся — отрицательный результат not-applied
// с именем; убирать нечего — done.

import type {
  RunOutput,
  SearchIndices,
  VerificationDatabase,
  VerificationRunInput,
  VerificationRunOutput,
} from './contracts.ts';

export interface CleanVerificationDatabaseDeps {
  readonly database: VerificationDatabase;
  readonly indices: SearchIndices;
  readonly output: RunOutput;
}

export class CleanVerificationDatabaseUseCase {
  private readonly deps: CleanVerificationDatabaseDeps;

  constructor(deps: CleanVerificationDatabaseDeps) {
    this.deps = deps;
  }

  async execute(input: VerificationRunInput): Promise<VerificationRunOutput> {
    await this.deps.database.drop();
    for (const indexName of await this.deps.indices.list()) {
      try {
        await this.deps.indices.remove(indexName);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        this.deps.output.err(`Индекс ${indexName} не удалён: ${reason}\n`);
        return { status: 'not-applied' };
      }
    }

    if (!(await this.deps.database.absent())) {
      this.deps.output.err(`База ${input.database.value} не удалена\n`);
      return { status: 'not-applied' };
    }
    const left = await this.deps.indices.list();
    if (left.length > 0) {
      this.deps.output.err(`Индексы не удалены: ${left.join(', ')}\n`);
      return { status: 'not-applied' };
    }
    this.deps.output.out(
      `Проверочная база данных пустая: база ${input.database.value} удалена; ` +
        `индексов с префиксом ${input.indexPrefix.value} нет.\n`,
    );
    return { status: 'done' };
  }
}

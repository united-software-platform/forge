// Сценарий использования «Подготовка Проверочной базы данных» — одно действие
// execute [CLAR-008]: сначала обе службы на связи — иначе базу не трогаем;
// затем пересоздание базы, удаление индексов с префиксом и проверка пустоты.
// Оставшийся или неудалённый индекс — ошибка окружения с именем.

import { EnvironmentError } from '../../shared/index.ts';
import type {
  RunOutput,
  SearchIndices,
  VerificationDatabase,
  VerificationRunInput,
  VerificationRunOutput,
} from './contracts.ts';

export interface PrepareVerificationDatabaseDeps {
  readonly database: VerificationDatabase;
  readonly indices: SearchIndices;
  readonly output: RunOutput;
}

export class PrepareVerificationDatabaseUseCase {
  private readonly deps: PrepareVerificationDatabaseDeps;

  constructor(deps: PrepareVerificationDatabaseDeps) {
    this.deps = deps;
  }

  async execute(input: VerificationRunInput): Promise<VerificationRunOutput> {
    // Сначала обе службы на связи — иначе базу не трогаем.
    await this.deps.database.checkConnection();
    await this.deps.indices.list();

    await this.deps.database.recreate();
    for (const indexName of await this.deps.indices.list()) {
      try {
        await this.deps.indices.remove(indexName);
      } catch (error) {
        throw new EnvironmentError(
          `Индекс ${indexName} не удалён при подготовке: ${reasonOf(error)}`,
        );
      }
    }
    const left = await this.deps.indices.list();
    if (left.length > 0) {
      throw new EnvironmentError(`После подготовки остались индексы: ${left.join(', ')}`);
    }
    this.deps.output.out(
      `Проверочная база данных пустая: PostgreSQL — база ${input.database.value} создана заново; ` +
        `OpenSearch — индексов с префиксом ${input.indexPrefix.value} нет.\n`,
    );
    return { status: 'done' };
  }
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

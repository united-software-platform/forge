// Сценарий использования «Проверка доступности служб» — одно действие
// execute [CLAR-008]: обе службы Проверочной базы данных отвечают и секреты
// заданы, ничего не меняется [CLAR-012..013]. Недоступная служба — ошибка
// окружения с именем службы, портом и причиной; её бросает реализация порта.

import type {
  RunOutput,
  SearchIndices,
  VerificationDatabase,
  VerificationRunInput,
  VerificationRunOutput,
} from './contracts.ts';

export interface PingVerificationDatabaseDeps {
  readonly database: VerificationDatabase;
  readonly indices: SearchIndices;
  readonly output: RunOutput;
}

export class PingVerificationDatabaseUseCase {
  private readonly deps: PingVerificationDatabaseDeps;

  constructor(deps: PingVerificationDatabaseDeps) {
    this.deps = deps;
  }

  async execute(input: VerificationRunInput): Promise<VerificationRunOutput> {
    // Сначала PostgreSQL, затем OpenSearch — прежде чем что-либо менять.
    await this.deps.database.checkConnection();
    await this.deps.indices.list();
    this.deps.output.out(
      `Службы доступны: PostgreSQL (порт ${input.postgresqlPort}) и OpenSearch (порт ${input.opensearchPort}) отвечают, секреты заданы.\n`,
    );
    return { status: 'done' };
  }
}

// Сценарий использования «Накат в Проверочную базу данных» — одно действие
// execute [CLAR-008]: Данные наката и целевая база проверяются до применения;
// реляционная цель применяется первой — Liquibase update по корневому
// changelog, затем индекс по каждому Index JSON. Отказ Liquibase делится
// правилом Домена: неприменимость — not-applied, среда — ошибка окружения;
// отказ OpenSearch — not-applied с сообщением, что реляционная цель применена.

import { EnvironmentError } from '../../shared/index.ts';
import { migrationFailureKind, tailOutput } from '../domain/migration-failure.ts';
import type {
  ApplyDataSource,
  Migrations,
  RunOutput,
  SearchIndices,
  VerificationDatabase,
  VerificationRunInput,
  VerificationRunOutput,
} from './contracts.ts';

export interface ApplyToVerificationDatabaseDeps {
  readonly database: VerificationDatabase;
  readonly indices: SearchIndices;
  readonly migrations: Migrations;
  readonly dataSource: ApplyDataSource;
  readonly output: RunOutput;
}

export class ApplyToVerificationDatabaseUseCase {
  private readonly deps: ApplyToVerificationDatabaseDeps;

  constructor(deps: ApplyToVerificationDatabaseDeps) {
    this.deps = deps;
  }

  async execute(input: VerificationRunInput): Promise<VerificationRunOutput> {
    const files = await this.deps.dataSource.read();
    await this.deps.database.requireTarget();

    const update = await this.deps.migrations.run('update');
    if (update.code !== 0) {
      const message =
        `Цель postgresql: liquibase update дал код ${update.code}.\n${tailOutput(update.output, 2000)}`;
      if (migrationFailureKind(update) === 'environment') {
        throw new EnvironmentError(message);
      }
      this.deps.output.err(`${message}\n`);
      return { status: 'not-applied' };
    }
    this.deps.output.out(`Цель postgresql: данные наката применены в базу ${input.database.value}.\n`);

    for (const file of files) {
      const indexName = `${input.indexPrefix.value}${file.name}`;
      try {
        await this.deps.indices.create(indexName, file.body);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        this.deps.output.err(
          `Цель postgresql применена; цель opensearch: схема индекса ${indexName} не применилась — ${reason}\n`,
        );
        return { status: 'not-applied' };
      }
    }
    this.deps.output.out(
      `Данные наката применены ко всем целям: PostgreSQL — база ${input.database.value}; ` +
        `OpenSearch — индексов создано: ${files.length}.\n`,
    );
    return { status: 'done' };
  }
}

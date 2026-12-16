// Сценарий использования «Подготовка Проверочной базы данных» — одно действие
// execute [CLAR-008]: сначала обе службы на связи — иначе базу не трогаем;
// затем пересоздание базы, удаление индексов с префиксом и проверка пустоты.
// С базовым комплектом после пересоздания цель приводится к базовой Версии
// модели: применяются changeset его корневого changelog и индексы — отказ
// применения даёт код 2 с выводом средства наката. Оставшийся или неудалённый
// индекс — ошибка окружения с именем.

import { EnvironmentError } from '../../shared/index.ts';
import type {
  BaseKitMaterial,
  Migrations,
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
  /** Миграции базового комплекта — Liquibase по его корневому changelog;
   *  обязателен, когда вызову передан материал базового комплекта. */
  readonly baseKitMigrations?: Migrations;
}

export interface PrepareVerificationDatabaseInput extends VerificationRunInput {
  /** Материал базового комплекта: цель приводится к базовой Версии модели. */
  readonly baseKit?: BaseKitMaterial;
}

export class PrepareVerificationDatabaseUseCase {
  private readonly deps: PrepareVerificationDatabaseDeps;

  constructor(deps: PrepareVerificationDatabaseDeps) {
    this.deps = deps;
  }

  async execute(input: PrepareVerificationDatabaseInput): Promise<VerificationRunOutput> {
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

    if (input.baseKit !== undefined) {
      await this.bringToBaseVersion(input);
      this.deps.output.out(
        `Проверочная база данных приведена к базовой Версии модели: применён комплект базовой Версии модели — ` +
          `создано индексов: ${input.baseKit.indices.length}.\n`,
      );
      return { status: 'done' };
    }

    this.deps.output.out(
      `Проверочная база данных пустая: PostgreSQL — база ${input.database.value} создана заново; ` +
        `OpenSearch — индексов с префиксом ${input.indexPrefix.value} нет.\n`,
    );
    return { status: 'done' };
  }

  /** Цель на базовой Версии модели: changeset базового комплекта и его
   *  индексы; отказ применения — ошибка окружения с выводом средства. */
  private async bringToBaseVersion(input: PrepareVerificationDatabaseInput): Promise<void> {
    if (this.deps.baseKitMigrations === undefined) {
      throw new EnvironmentError('миграции базового комплекта не переданы подготовке');
    }
    const update = await this.deps.baseKitMigrations.run('update', { baseKit: true });
    if (update.code !== 0) {
      throw new EnvironmentError(
        `Базовый комплект не применился: liquibase update дал код ${update.code}.\n${update.output.slice(-4000)}`,
      );
    }
    for (const file of input.baseKit?.indices ?? []) {
      const indexName = `${input.indexPrefix.value}${file.name}`;
      try {
        await this.deps.indices.create(indexName, file.body);
      } catch (error) {
        throw new EnvironmentError(
          `Индекс ${indexName} базового комплекта не создан: ${reasonOf(error)}`,
        );
      }
    }
  }
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// Сценарий использования «Сверка 2 — применимость данных наката» — одно
// действие execute [CLAR-008]: Данные наката и целевая база проверяются до
// пробы; реляционная цель — проба Liquibase update-sql без применения,
// поисковая — статическая проверка Index JSON и пустоты цели. Отказ пробы
// классифицируется правилом исхода отказа из входа «Наката». Цель не
// меняется: методы порта — только читающие.

import { EnvironmentError } from '../../shared/index.ts';
import { migrationFailureKind, tailOutput } from '../../apply/index.ts';
import type {
  ApplyDataProbe,
  ApplyIndexFile,
  CheckApplyDataInput,
  CheckApplyDataOutput,
  CheckApplyDataReporter,
} from './contracts.ts';

export interface CheckApplyDataDeps {
  readonly probe: ApplyDataProbe;
  readonly reporter: CheckApplyDataReporter;
}

export class CheckApplyDataUseCase {
  private readonly deps: CheckApplyDataDeps;

  constructor(deps: CheckApplyDataDeps) {
    this.deps = deps;
  }

  async execute(input: CheckApplyDataInput): Promise<CheckApplyDataOutput> {
    const files = await this.deps.probe.readIndexFiles();
    await this.deps.probe.requireDatabase();

    const postgresqlApplicable = await this.checkPostgresql();
    const opensearchApplicable = await this.checkOpensearch(files, input.indexPrefix);

    if (!postgresqlApplicable || !opensearchApplicable) {
      this.deps.reporter.err('Сверка 2: данные наката не применимы к целям.\n');
      return { status: 'not-applicable' };
    }
    this.deps.reporter.out('Сверка 2: данные наката применимы к обеим целям.\n');
    return { status: 'applicable' };
  }

  /** Реляционная цель — проба Liquibase update-sql; SQL печатается пробой
   *  по мере появления. Отказ делится правилом «Наката»: неприменимость —
   *  отрицательный результат, среда — ошибка окружения. */
  private async checkPostgresql(): Promise<boolean> {
    const sql = await this.deps.probe.previewMigrations();
    if (sql.code === 0) {
      this.deps.reporter.out('Цель postgresql: применимы — SQL выше будет применён.\n');
      return true;
    }
    if (migrationFailureKind(sql) === 'environment') {
      throw new EnvironmentError(
        `Сверка 2 не смогла выполниться: liquibase update-sql дал код ${sql.code}.\n${tailOutput(sql.output, 2000)}`,
      );
    }
    // Причина — в поток ошибок: оттуда её читает стоп-знак 2 Рабочего процесса.
    this.deps.reporter.err(
      `Цель postgresql: данные наката не применимы — liquibase update-sql дал код ${sql.code}.\n${tailOutput(sql.output, 1500)}\n`,
    );
    return false;
  }

  /** Поисковая цель — статическая: штатного dry-run у цели нет. Index JSON
   *  разбирается и описывает mappings.properties; цель пуста — индексов
   *  с префиксом нет. Возвращает false, когда данные не применимы. */
  private async checkOpensearch(files: readonly ApplyIndexFile[], indexPrefix: string): Promise<boolean> {
    const problems: string[] = [];
    for (const file of files) {
      const label = `${indexPrefix}${file.name}`;
      let body: unknown;
      try {
        body = JSON.parse(file.body);
      } catch (error) {
        problems.push(`${label}: Index JSON не разбирается — ${error instanceof Error ? error.message : String(error)}`);
        continue;
      }
      const properties = (body as { mappings?: { properties?: unknown } } | null)?.mappings?.properties;
      if (typeof properties !== 'object' || properties === null) {
        problems.push(`${label}: в Index JSON нет mappings.properties`);
        continue;
      }
      const fields = Object.entries(properties as Record<string, { type?: unknown }>).map(
        ([name, definition]) => `${name}:${typeof definition.type === 'string' ? definition.type : '?'}`,
      );
      this.deps.reporter.out(`Будет создан индекс ${label}: ${fields.join(', ')}\n`);
    }
    for (const indexName of await this.deps.probe.listIndices()) {
      problems.push(`${indexName}: индекс уже есть в Проверочной базе данных`);
    }
    if (problems.length > 0) {
      for (const problem of problems) {
        this.deps.reporter.err(`${problem}\n`);
      }
      this.deps.reporter.out('Цель opensearch: данные наката не применимы.\n');
      return false;
    }
    this.deps.reporter.out(
      'Цель opensearch: Index JSON разбирается и описывает mapping, цель пуста — данные наката применимы; ' +
        'проверка статическая: штатного dry-run у цели нет.\n',
    );
    return true;
  }
}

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
    const mappings = await this.deps.probe.readMappingFiles();
    await this.deps.probe.requireDatabase();

    const postgresqlApplicable = await this.checkPostgresql();
    const opensearchApplicable = await this.checkOpensearch(files, mappings, input);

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
   *  и дополнения mapping разбираются и описывают свойства; без базового
   *  комплекта цель пуста — индексов с префиксом нет; с базовым комплектом
   *  на цели допустимы только его индексы. Возвращает false, когда данные
   *  не применимы. */
  private async checkOpensearch(
    files: readonly ApplyIndexFile[],
    mappings: readonly ApplyIndexFile[],
    input: CheckApplyDataInput,
  ): Promise<boolean> {
    const problems: string[] = [];
    for (const file of files) {
      const label = `${input.indexPrefix}${file.name}`;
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
    }
    for (const mapping of mappings) {
      const label = `${input.indexPrefix}${mapping.name}`;
      let body: unknown;
      try {
        body = JSON.parse(mapping.body);
      } catch (error) {
        problems.push(`${label}: дополнение mapping не разбирается — ${error instanceof Error ? error.message : String(error)}`);
        continue;
      }
      const properties = (body as { properties?: unknown } | null)?.properties;
      if (typeof properties !== 'object' || properties === null) {
        problems.push(`${label}: в дополнении mapping нет properties`);
      }
    }

    const existing = await this.deps.probe.listIndices();
    if (input.baseKitIndices === undefined) {
      for (const indexName of existing) {
        problems.push(`${indexName}: индекс уже есть в Проверочной базе данных`);
      }
      if (problems.length > 0) {
        for (const problem of problems) {
          this.deps.reporter.err(`${problem}\n`);
        }
        this.deps.reporter.out('Цель opensearch: данные наката не применимы.\n');
        return false;
      }
      for (const file of files) {
        const label = `${input.indexPrefix}${file.name}`;
        const body = JSON.parse(file.body) as { mappings?: { properties?: Record<string, { type?: unknown }> } };
        const fields = Object.entries(body.mappings?.properties ?? {}).map(
          ([name, definition]) => `${name}:${typeof definition.type === 'string' ? definition.type : '?'}`,
        );
        this.deps.reporter.out(`Будет создан индекс ${label}: ${fields.join(', ')}\n`);
      }
      this.deps.reporter.out(
        'Цель opensearch: Index JSON разбирается и описывает mapping, цель пуста — данные наката применимы; ' +
          'проверка статическая: штатного dry-run у цели нет.\n',
      );
      return true;
    }

    // Цель на базовой Версии модели: допустимы только индексы базового
    // комплекта — существующие названы дополняемыми, отсутствующие создаваемыми.
    const expected = new Set(input.baseKitIndices.map((name) => `${input.indexPrefix}${name}`));
    for (const indexName of existing) {
      if (!expected.has(indexName)) {
        problems.push(`${indexName}: индекс вне базового комплекта — на цели допустимы только индексы базового комплекта`);
      }
    }
    if (problems.length > 0) {
      for (const problem of problems) {
        this.deps.reporter.err(`${problem}\n`);
      }
      this.deps.reporter.out('Цель opensearch: данные наката не применимы.\n');
      return false;
    }
    for (const file of files) {
      const label = `${input.indexPrefix}${file.name}`;
      const line = expected.has(label)
        ? `Индекс ${label} существует — будет дополнен mapping`
        : `Будет создан индекс ${label}`;
      this.deps.reporter.out(`${line}\n`);
    }
    for (const mapping of mappings) {
      this.deps.reporter.out(`Дополнение mapping ${input.indexPrefix}${mapping.name}\n`);
    }
    this.deps.reporter.out(
      'Цель opensearch: цель на базовой Версии модели — индексы базового комплекта на месте, ' +
        'данные наката применимы; проверка статическая: штатного dry-run у цели нет.\n',
    );
    return true;
  }
}

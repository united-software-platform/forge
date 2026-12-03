// Сценарий использования «Вывод данных наката» — одно действие execute [CLAR-008]:
// прочитать модель и конфигурацию, применить правила, для каждой цели получить
// файлы у адаптера и записать их через порт записи [CLAR-012..013].

import { buildModel } from '../../data-model/domain/rules.ts';
import type { Violation } from '../../data-model/domain/violation.ts';
import type { ConfigReader, ModelReader } from '../../data-model/application/contracts.ts';
import type {
  OpensearchTargetAdapter,
  PostgresqlTargetAdapter,
  ResultFile,
  ResultWriter,
} from './contracts.ts';

export type ApplyDataOutputOutput =
  | { readonly status: 'written'; readonly files: readonly string[] }
  | { readonly status: 'empty' }
  | { readonly status: 'violations'; readonly violations: readonly Violation[] };

export interface ApplyDataOutputDeps {
  readonly modelReader: ModelReader;
  readonly configReader: ConfigReader;
  readonly resultWriter: ResultWriter;
  readonly postgresqlAdapter?: PostgresqlTargetAdapter;
  readonly opensearchAdapter?: OpensearchTargetAdapter;
}

export class ApplyDataOutputUseCase {
  private readonly deps: ApplyDataOutputDeps;

  constructor(deps: ApplyDataOutputDeps) {
    this.deps = deps;
  }

  async execute(): Promise<ApplyDataOutputOutput> {
    const read = await this.deps.modelReader.read();
    if (read.kind === 'empty') {
      return { status: 'empty' };
    }

    const { model, violations: modelViolations } = buildModel(read.source);
    if (modelViolations.length > 0) {
      return { status: 'violations', violations: modelViolations };
    }
    if (model.entities.length === 0) {
      return { status: 'empty' };
    }

    const { config, violations: configViolations } =
      await this.deps.configReader.read();
    if (configViolations.length > 0) {
      return { status: 'violations', violations: configViolations };
    }

    const files: ResultFile[] = [];
    if (config?.postgresql !== undefined && this.deps.postgresqlAdapter !== undefined) {
      files.push(...this.deps.postgresqlAdapter.render(model, config.postgresql));
    }
    if (config?.opensearch !== undefined && this.deps.opensearchAdapter !== undefined) {
      files.push(...this.deps.opensearchAdapter.render(model, config.opensearch));
    }

    await this.deps.resultWriter.write(files);
    return { status: 'written', files: files.map((f) => f.path) };
  }
}

// Сценарий использования «Вывод данных наката» — одно действие execute [CLAR-008]:
// прочитать модель, применить правила, для каждой цели получить файлы у адаптера
// и записать их через порт записи [CLAR-012..013]. Обе цели выводятся всегда —
// настройка целей константна: схема реляционной цели public, префикс имён
// индексов пуст; конфигурации целей нет, найденный forge.yaml не читается.
// Базовая отметка имён файлов changeset строится из часов и передаётся адаптеру
// реляционной цели; напрямую к Домену обработчик не обращается [CLAR-016].
// С базовым комплектом черновик сравнивается с уже сгенерированным:
// выводятся только дополнения — их отметки позже позднейшей отметки базового
// комплекта; всё, что не дополнение, — нарушение с файлом и строкой.

import { buildModel } from '../../index.ts';
import type { Violation } from '../../index.ts';
import type { ModelReader } from '../../index.ts';
import { VersionTimestamp } from '../domain/version-timestamp.ts';
import { readGeneratedChangesets } from '../domain/generated-changesets.ts';
import { compareDraftWithGenerated } from '../domain/model-additions.ts';
import { collectUsedEnumTypeNames } from '../domain/enum-type-names.ts';
import type {
  BaseKitSource,
  Clock,
  OpensearchTargetAdapter,
  PostgresqlTargetAdapter,
  ResultFile,
  ResultWriter,
} from './contracts.ts';

export type ApplyDataOutputOutput =
  | { readonly status: 'written'; readonly files: readonly string[] }
  | { readonly status: 'empty' }
  | { readonly status: 'no-additions' }
  | { readonly status: 'violations'; readonly violations: readonly Violation[] };

export interface ApplyDataOutputDeps {
  readonly modelReader: ModelReader;
  readonly resultWriter: ResultWriter;
  readonly clock: Clock;
  readonly baseKitSource?: BaseKitSource;
  readonly postgresqlAdapter?: PostgresqlTargetAdapter;
  readonly opensearchAdapter?: OpensearchTargetAdapter;
}

/** Константы целей вывода: обе цели выводятся всегда — схема реляционной
 *  цели public, префикс имён индексов пуст. */
const POSTGRESQL_TARGET = { schema: 'public' } as const;
const OPENSEARCH_TARGET = { indexPrefix: '' } as const;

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

    let additions = undefined;
    let latestBaseStamp: string | undefined = undefined;
    if (this.deps.baseKitSource !== undefined) {
      const changesets = await this.deps.baseKitSource.read();
      const reading = readGeneratedChangesets(changesets);
      if (reading.violations.length > 0) {
        return { status: 'violations', violations: reading.violations };
      }
      latestBaseStamp = reading.content.latestStamp;
      const outcome = compareDraftWithGenerated(
        read.source,
        model,
        reading.content,
        collectUsedEnumTypeNames(model),
      );
      if (outcome.status === 'violations') {
        return { status: 'violations', violations: outcome.violations };
      }
      if (outcome.status === 'none') {
        return { status: 'no-additions' };
      }
      additions = outcome.additions;
    }

    const files: ResultFile[] = [];
    if (this.deps.postgresqlAdapter !== undefined) {
      const baseTimestamp = this.baseTimestamp(latestBaseStamp);
      files.push(...this.deps.postgresqlAdapter.render(model, POSTGRESQL_TARGET, baseTimestamp, additions));
    }
    if (this.deps.opensearchAdapter !== undefined) {
      files.push(...this.deps.opensearchAdapter.render(model, OPENSEARCH_TARGET, additions));
    }

    await this.deps.resultWriter.write(files);
    return { status: 'written', files: files.map((f) => f.path) };
  }

  /** Базовая отметка вывода: текущий момент; дополнения стартуют позже
   *  позднейшей отметки базового комплекта — файлы комплекта применяются
   *  после прежних. */
  private baseTimestamp(latestBaseStamp: string | undefined): VersionTimestamp {
    const now = VersionTimestamp.fromInstant(this.deps.clock.now());
    if (latestBaseStamp === undefined) {
      return now;
    }
    const latest = VersionTimestamp.fromDigits(latestBaseStamp).plusMinutes(1);
    return latest.digits > now.digits ? latest : now;
  }
}

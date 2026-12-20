// Сценарий использования «Сверка Модели из базы данных с черновиком» — одно
// действие execute [CLAR-008]. Порядок шагов: модель, её нарушения, ожидаемый
// образ, чтение базы данных, правило, отчёт [CLAR-012..013]. Координаты цели —
// аргументы команды: схема postgresql — константа public, префикс индексов —
// аргумент с пустым умолчанию; конфигурации целей нет, найденный forge.yaml
// не читается. До базы данных дело доходит только с исправным черновиком.

import { buildModel } from '../../index.ts';
import type { DomainModel } from '../../index.ts';
import type { Violation } from '../../index.ts';
import type { ModelReader } from '../../index.ts';
import { EnvironmentError } from '../../shared/index.ts';
import { verify } from '../domain/verify.ts';
import type { TargetImage } from '../domain/image.ts';
import type {
  DraftImageBuilder,
  ReportWriter,
  TargetConnection,
  TargetSchemaReader,
  VerificationInput,
  VerificationOutput,
} from './contracts.ts';

export interface VerifyModelDeps {
  readonly modelReader: ModelReader;
  readonly draftImageBuilder: DraftImageBuilder;
  readonly targetSchemaReader: TargetSchemaReader;
  readonly reportWriter: ReportWriter;
}

const EMPTY_MODEL: DomainModel = { entities: [], enums: [] };

export class VerifyModelUseCase {
  private readonly deps: VerifyModelDeps;

  constructor(deps: VerifyModelDeps) {
    this.deps = deps;
  }

  async execute(input: VerificationInput): Promise<VerificationOutput> {
    const read = await this.deps.modelReader.read();
    const { model, violations: modelViolations } =
      read.kind === 'empty'
        ? { model: EMPTY_MODEL, violations: [] as readonly Violation[] }
        : buildModel(read.source);
    if (modelViolations.length > 0) {
      return { status: 'violations', violations: modelViolations };
    }

    const connection = connectionOf(input);

    const expected = this.deps.draftImageBuilder.build(model, input.target);
    const actual = await this.readTarget(connection);

    const differences = verify(expected, actual);
    this.deps.reportWriter.write(input.target, differences);
    return differences.length === 0
      ? { status: 'matches' }
      : { status: 'differences', differences };
  }

  /** Ошибка читателя цели — ошибка окружения с кодом возврата 2. */
  private async readTarget(connection: TargetConnection): Promise<TargetImage> {
    try {
      return await this.deps.targetSchemaReader.read(connection);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const target = connection.kind;
      throw new EnvironmentError(
        `не удалось прочитать схему БД цели ${target}: ${reason}`,
      );
    }
  }
}

/** Собирает подключение цели: схема postgresql — константа public, префикс
 *  индексов — аргумент команды с пустым умолчанию. */
function connectionOf(input: VerificationInput): TargetConnection {
  if (input.target === 'postgresql') {
    return {
      kind: 'postgresql',
      host: input.host,
      port: input.port,
      user: input.user,
      password: input.password,
      database: input.database ?? '',
      schema: 'public',
    };
  }
  return {
    kind: 'opensearch',
    host: input.host,
    port: input.port,
    user: input.user,
    password: input.password,
    indexPrefix: input.indexPrefix ?? '',
  };
}

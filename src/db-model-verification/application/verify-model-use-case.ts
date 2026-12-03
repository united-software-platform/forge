// Сценарий использования «Сверка Модели из базы данных с черновиком» — одно
// действие execute [CLAR-008]. Порядок шагов по D5: модель, её нарушения,
// конфигурация, её нарушения, ожидаемый образ, чтение базы данных, правило,
// отчёт [CLAR-012..013]. До базы данных дело доходит только с исправным
// черновиком и конфигурацией.

import { buildModel } from '../../data-model/domain/rules.ts';
import type { DomainModel } from '../../data-model/domain/model.ts';
import type { Violation } from '../../data-model/domain/violation.ts';
import type {
  ConfigReader,
  ModelReader,
  TargetConfiguration,
} from '../../data-model/application/contracts.ts';
import { EnvironmentError } from '../../data-model/application/errors.ts';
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
  readonly configReader: ConfigReader;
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

    const { config, violations: configViolations } = await this.deps.configReader.read();
    if (configViolations.length > 0) {
      return { status: 'violations', violations: configViolations };
    }

    const connection = connectionOf(input, config);
    if ('violation' in connection) {
      return { status: 'violations', violations: [connection.violation] };
    }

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

/** Собирает подключение цели; цель без записи в конфигурации — нарушение. */
function connectionOf(
  input: VerificationInput,
  config: TargetConfiguration | undefined,
): TargetConnection | { readonly violation: Violation } {
  if (input.target === 'postgresql') {
    const schema = config?.postgresql?.schema;
    if (schema === undefined) {
      return {
        violation: {
          file: 'forge.yaml',
          line: 0,
          message: 'цель postgresql не настроена в конфигурации целей (targets.postgresql)',
        },
      };
    }
    return {
      kind: 'postgresql',
      host: input.host,
      port: input.port,
      user: input.user,
      password: input.password,
      database: input.database ?? '',
      schema,
    };
  }

  const indexPrefix = input.indexPrefix ?? config?.opensearch?.indexPrefix;
  if (indexPrefix === undefined) {
    return {
      violation: {
        file: 'forge.yaml',
        line: 0,
        message: 'цель opensearch не настроена в конфигурации целей (targets.opensearch)',
      },
    };
  }
  return {
    kind: 'opensearch',
    host: input.host,
    port: input.port,
    user: input.user,
    password: input.password,
    indexPrefix,
  };
}

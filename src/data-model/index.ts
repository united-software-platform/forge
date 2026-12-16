// Публичный вход контекста-владельца Модели данных: типы модели, источника
// и нарушения, правила формата, порты чтения и фабрики читателей. Импорт
// внутренних файлов контекста из другого контекста запрещён — только отсюда.

export type {
  ScalarType,
  AttributeType,
  DomainAttribute,
  DomainEnum,
  DomainEntity,
  DomainModel,
} from './domain/model.ts';
export type {
  SourceField,
  SourceMessage,
  SourceEnumValue,
  SourceEnum,
  SourceFile,
  ModelSource,
} from './domain/source.ts';
export type { Violation } from './domain/violation.ts';
export { compareViolations } from './domain/violation.ts';
export { buildModel } from './domain/rules.ts';
export type { BuildModelResult } from './domain/rules.ts';
export { toSnakeCase } from './domain/naming.ts';
export type {
  ModelReader,
  ModelReadResult,
  TargetConfiguration,
  ConfigReader,
  ConfigReadResult,
} from './application/contracts.ts';
export { listProtoFiles, parseBufImage } from './infrastructure/buf-model-reader.ts';

import { BufModelReader } from './infrastructure/buf-model-reader.ts';
import { ForgeConfigReader } from './infrastructure/forge-config-reader.ts';
import type { ModelReader, ConfigReader } from './application/contracts.ts';

/** Читатель Модели данных каталога моделируемого проекта — через buf. */
export function createModelReader(projectDir: string): ModelReader {
  return new BufModelReader(projectDir);
}

/** Читатель конфигурации целей каталога моделируемого проекта — forge.yaml. */
export function createConfigReader(projectDir: string): ConfigReader {
  return new ForgeConfigReader(projectDir);
}

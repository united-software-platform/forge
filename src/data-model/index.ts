// Публичный вход контекста-владельца Модели данных: типы модели, источника
// и нарушения, правила формата, правила имён и пространство имён модуля,
// порты чтения и фабрики читателей. Импорт внутренних файлов контекста
// из другого контекста запрещён — только отсюда.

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
export {
  RESERVED_TYPE_NAMES,
  enumValuePrefix,
  isPackageName,
  isPascalCase,
  isReservedTypeName,
  isSnakeCase,
  isUpperSnakeCase,
  ModuleNamespace,
} from './domain/names.ts';
export { parseCommonTypeDesignation } from './domain/type-designation.ts';
export type {
  ProjectNode,
  ProjectNodeKind,
  ProjectNodeState,
  ProjectModel,
  ModelNode,
  EntityNode,
  AttributeNode,
  EnumNode,
  EnumValueNode,
  ProjectModelActionInput,
  AttributeChangeInput,
  ProjectModelActionViolation,
  ProjectModelActionResult,
  ProjectModelChange,
} from './domain/project-model.ts';
export {
  buildProjectModel,
  findProjectNode,
  validateProjectModel,
  walkProjectNode,
} from './domain/project-model.ts';
export type { BuildProjectModelResult } from './domain/project-model.ts';
export type {
  ModelReader,
  ModelReadResult,
} from './application/contracts.ts';
export { listProtoFiles, parseBufImage } from './infrastructure/buf-model-reader.ts';

import { BufModelReader } from './infrastructure/buf-model-reader.ts';
import type { ModelReader } from './application/contracts.ts';

/** Читатель Модели данных каталога моделируемого проекта — через buf. */
export function createModelReader(projectDir: string): ModelReader {
  return new BufModelReader(projectDir);
}

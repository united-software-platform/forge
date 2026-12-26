// План правки черновика: что и куда добавить. План несёт файл относительно
// проекта (proto/…), имена, тип из словаря, номера поля и значений, префикс
// перечисления и пакет создаваемого файла; синтаксис proto в Домен не входит —
// запись по плану делает Инфраструктура (D2, D7).

import type {
  AttributeType,
  DomainModel,
} from '../../index.ts';
import type {
  ModelSource,
  EntityNode,
  EnumNode,
  ModelNode,
  ProjectModel,
  ProjectModelChange,
  SourceEnum,
  SourceFile,
  SourceMessage,
} from '../../index.ts';
import {
  enumValuePrefix,
  isPascalCase,
  isReservedTypeName,
  isSnakeCase,
  isUpperSnakeCase,
  parseCommonTypeDesignation,
  ModuleNamespace,
} from '../../index.ts';

export interface AddEntityPlan {
  readonly kind: 'add-entity';
  /** Файл черновика относительно проекта: proto/<сегменты пакета>/model.proto. */
  readonly file: string;
  /** Файл нужно создать с заголовком и пакетом. */
  readonly createFile: boolean;
  /** Пакет создаваемого файла; задан только при createFile. */
  readonly packageName?: string;
  readonly entityName: string;
}

export interface AddAttributePlan {
  readonly kind: 'add-attribute';
  readonly file: string;
  readonly entityName: string;
  readonly attributeName: string;
  readonly attributeType: AttributeType;
  readonly optional: boolean;
  /** Номер нового поля: на единицу больше наибольшего в Сущности. */
  readonly number: number;
}

export interface EnumValueEntry {
  readonly name: string;
  readonly number: number;
}

export interface AddEnumPlan {
  readonly kind: 'add-enum';
  readonly file: string;
  readonly createFile: boolean;
  readonly packageName?: string;
  readonly enumName: string;
  /** Значения с префиксом и номерами; нулевое UNSPECIFIED — первым. */
  readonly values: readonly EnumValueEntry[];
}

export interface AddEnumValuePlan {
  readonly kind: 'add-enum-value';
  readonly file: string;
  readonly enumName: string;
  readonly valueName: string;
  /** Номер нового значения: на единицу больше наибольшего в перечислении. */
  readonly number: number;
}

export type EditPlan =
  | AddEntityPlan
  | AddAttributePlan
  | AddEnumPlan
  | AddEnumValuePlan;

/** План правки commit Модели проекта: действующие планы дополнений и новые
 *  планы — удаление, изменение Атрибута, файлы моделей. */
export type CommitEditPlan =
  | EditPlan
  | ChangeAttributePlan
  | RemoveEntityPlan
  | RemoveAttributePlan
  | RemoveEnumPlan
  | RemoveEnumValuePlan
  | CreateModelFilePlan
  | RemoveModelFilePlan;

/** Планы commit, правящие один файл. */
export type CommitFilePlan = Exclude<CommitEditPlan, RemoveModelFilePlan>;

/** Атрибут в составе создаваемого файла модели: имя, тип, обязательность,
 *  номер — из дерева Модели проекта. */
export interface PlannedAttribute {
  readonly name: string;
  readonly type: AttributeType;
  readonly optional: boolean;
  readonly number: number;
}

/** Изменение Атрибута: тип и обязательность; номер и комментарии строки
 *  поля на месте. */
export interface ChangeAttributePlan {
  readonly kind: 'change-attribute';
  readonly file: string;
  readonly entityName: string;
  readonly attributeName: string;
  readonly attributeType: AttributeType;
  readonly optional: boolean;
}

/** Удаление Сущности: сообщения Сущности и её идентификатора. */
export interface RemoveEntityPlan {
  readonly kind: 'remove-entity';
  readonly file: string;
  readonly entityName: string;
}

export interface RemoveAttributePlan {
  readonly kind: 'remove-attribute';
  readonly file: string;
  readonly entityName: string;
  readonly attributeName: string;
}

export interface RemoveEnumPlan {
  readonly kind: 'remove-enum';
  readonly file: string;
  readonly enumName: string;
}

export interface RemoveEnumValuePlan {
  readonly kind: 'remove-enum-value';
  readonly file: string;
  readonly enumName: string;
  readonly valueName: string;
}

/** Создание файла модели: заголовок пакета и объявления состава —
 *  Сущности с Атрибутами, перечисления со значениями. */
export interface CreateModelFilePlan {
  readonly kind: 'create-model-file';
  readonly file: string;
  readonly packageName: string;
  readonly entities: readonly { readonly name: string; readonly attributes: readonly PlannedAttribute[] }[];
  readonly enums: readonly { readonly name: string; readonly values: readonly EnumValueEntry[] }[];
}

/** Удаление файлов пакета модели с опустевшими каталогами. */
export interface RemoveModelFilePlan {
  readonly kind: 'remove-model-file';
  readonly files: readonly string[];
}

export type PlanResult<TPlan> =
  | { readonly plan: TPlan }
  | { readonly violations: readonly string[] };

/** Цель записи нового объявления: существующий model.proto либо создаваемый в каталоге пакета. */
type ModelFileTarget =
  | { readonly file: string; readonly createFile: boolean; readonly packageName?: string }
  | { readonly violations: readonly string[] };

export function planAddEntity(
  _model: DomainModel,
  source: ModelSource,
  entityName: string,
  namespace: ModuleNamespace,
): PlanResult<AddEntityPlan> {
  const violations: string[] = [];
  checkTopLevelName(violations, entityName, 'Сущности');
  if (messageNames(source).has(entityName)) {
    violations.push(`имя занято сообщением черновика: ${entityName}`);
  }
  if (source.files.some((file) => file.enums.some((en) => en.name === entityName))) {
    violations.push(`имя занято перечислением черновика: ${entityName}`);
  }
  if (messageNames(source).has(`${entityName}Id`)) {
    violations.push(`сообщение-идентификатор ${entityName}Id уже есть в черновике, а Сущности ${entityName} нет`);
  }

  const target = modelFileTarget(source, namespace);
  if ('violations' in target) return { violations: [...violations, ...target.violations] };
  if (violations.length > 0) return { violations };
  return { plan: { kind: 'add-entity', ...target, entityName } };
}

export function planAddAttribute(
  model: DomainModel,
  source: ModelSource,
  entityName: string,
  attributeName: string,
  typeDesignation: string,
  optional: boolean,
): PlanResult<AddAttributePlan> {
  const violations: string[] = [];
  if (!isSnakeCase(attributeName)) {
    violations.push(`имя Атрибута вне правила snake_case: ${attributeName}`);
  }

  const entity = model.entities.find((candidate) => candidate.name === entityName);
  const entityFile = findMessageFile(source, entityName);
  if (entity === undefined || entityFile === undefined) {
    return { violations: [`Сущности ${entityName} нет в черновике`, ...violations] };
  }
  if (entity.attributes.some((attribute) => attribute.name === attributeName)) {
    violations.push(`Атрибут ${attributeName} уже есть в Сущности ${entityName}`);
  }

  const attributeType = parseTypeDesignation(model, source, typeDesignation, entityFile, violations);

  if (violations.length > 0 || attributeType === undefined) {
    return { violations };
  }

  const message = findMessage(entityFile, entityName);
  const maxNumber = Math.max(0, ...(message?.fields.map((field) => field.number) ?? []));
  return {
    plan: {
      kind: 'add-attribute',
      file: `proto/${entityFile.name}`,
      entityName,
      attributeName,
      attributeType,
      optional,
      number: maxNumber + 1,
    },
  };
}

export function planAddEnum(
  _model: DomainModel,
  source: ModelSource,
  enumName: string,
  rawValues: readonly string[],
  namespace: ModuleNamespace,
): PlanResult<AddEnumPlan> {
  const violations: string[] = [];
  checkTopLevelName(violations, enumName, 'перечисления');
  if (messageNames(source).has(enumName)) {
    violations.push(`имя занято сообщением черновика: ${enumName}`);
  }
  if (source.files.some((file) => file.enums.some((en) => en.name === enumName))) {
    violations.push(`имя занято перечислением черновика: ${enumName}`);
  }

  const prefix = enumValuePrefix(enumName);
  const seen = new Set<string>();
  for (const rawValue of rawValues) {
    if (!isUpperSnakeCase(rawValue)) {
      violations.push(`имя значения перечисления вне правила верхнего регистра: ${rawValue}`);
      continue;
    }
    if (rawValue.startsWith(prefix)) {
      violations.push(`значение ${rawValue}: префикс ${prefix} добавляет Инструмент — передайте имя без префикса`);
      continue;
    }
    if (seen.has(rawValue)) {
      violations.push(`значение ${rawValue} передано дважды`);
      continue;
    }
    seen.add(rawValue);
  }

  const target = modelFileTarget(source, namespace);
  if ('violations' in target) return { violations: [...violations, ...target.violations] };
  if (violations.length > 0) return { violations };

  return {
    plan: {
      kind: 'add-enum',
      ...target,
      enumName,
      values: [
        { name: `${prefix}UNSPECIFIED`, number: 0 },
        ...rawValues.map((rawValue, index) => ({
          name: `${prefix}${rawValue}`,
          number: index + 1,
        })),
      ],
    },
  };
}

export function planAddEnumValue(
  model: DomainModel,
  source: ModelSource,
  enumName: string,
  rawValue: string,
): PlanResult<AddEnumValuePlan> {
  const violations: string[] = [];
  if (!isUpperSnakeCase(rawValue)) {
    violations.push(`имя значения перечисления вне правила верхнего регистра: ${rawValue}`);
  }

  const domainEnum = model.enums.find((candidate) => candidate.name === enumName);
  const enumFile = findEnumFile(source, enumName);
  if (domainEnum === undefined || enumFile === undefined) {
    return { violations: [`перечисления ${enumName} нет в черновике`, ...violations] };
  }

  const prefix = enumValuePrefix(enumName);
  if (rawValue.startsWith(prefix)) {
    violations.push(`значение ${rawValue}: префикс ${prefix} добавляет Инструмент — передайте имя без префикса`);
  }

  const sourceEnum = findEnum(enumFile, enumName);
  const valueName = `${prefix}${rawValue}`;
  const existing = sourceEnum?.values.find((value) => value.name === valueName);
  if (existing !== undefined) {
    violations.push(`значение ${valueName} уже есть в перечислении ${enumName}`);
  }

  if (violations.length > 0) return { violations };

  const maxNumber = Math.max(0, ...(sourceEnum?.values.map((value) => value.number) ?? []));
  return {
    plan: {
      kind: 'add-enum-value',
      file: `proto/${enumFile.name}`,
      enumName,
      valueName,
      number: maxNumber + 1,
    },
  };
}

/** Имя верхнего уровня: PascalCase, не занятое обозначением типа и объявлениями. */
function checkTopLevelName(violations: string[], name: string, what: string): void {
  if (!isPascalCase(name)) {
    violations.push(`имя ${what} вне правила PascalCase: ${name}`);
  }
  if (isReservedTypeName(name)) {
    violations.push(`имя занято обозначением типа: ${name}`);
  }
}

function messageNames(source: ModelSource): Set<string> {
  const names = new Set<string>();
  for (const file of source.files) {
    for (const message of file.messages) names.add(message.name);
  }
  return names;
}

function findMessageFile(source: ModelSource, messageName: string): SourceFile | undefined {
  return source.files.find((file) => file.messages.some((message) => message.name === messageName));
}

function findEnumFile(source: ModelSource, enumName: string): SourceFile | undefined {
  return source.files.find((file) => file.enums.some((en) => en.name === enumName));
}

function findMessage(file: SourceFile, messageName: string): SourceMessage | undefined {
  return file.messages.find((message) => message.name === messageName);
}

function findEnum(file: SourceFile, enumName: string): SourceEnum | undefined {
  return file.enums.find((en) => en.name === enumName);
}

/**
 * Разбирает обозначение типа Атрибута: общая часть — скаляр словаря,
 * Timestamp, Date — функцией корня; именованные типы — существующее
 * перечисление или Сущность (ссылка) — по черновику. Тип сообщения другого
 * пакета — нарушение: короткие имена разрешаются только внутри одного пакета.
 */
function parseTypeDesignation(
  model: DomainModel,
  source: ModelSource,
  designation: string,
  entityFile: SourceFile,
  violations: string[],
): AttributeType | undefined {
  const common = parseCommonTypeDesignation(designation);
  if (common !== null) {
    return common;
  }

  const domainEnum = model.enums.find((candidate) => candidate.name === designation);
  if (domainEnum !== undefined) {
    checkSamePackage(source, designation, findEnumFile(source, designation), entityFile, violations);
    return { kind: 'enum', enumFullName: domainEnum.fullName };
  }

  const targetEntity = model.entities.find((candidate) => candidate.name === designation);
  if (targetEntity !== undefined) {
    const targetFile = findMessageFile(source, designation);
    checkSamePackage(source, designation, targetFile, entityFile, violations);
    const targetMessage = targetFile !== undefined ? findMessage(targetFile, designation) : undefined;
    const fullName = targetMessage?.fullName ?? designation;
    return { kind: 'identifier', idMessageFullName: `${fullName}Id` };
  }

  violations.push(`тип вне словаря: ${designation} (допустимы скаляры словаря, Timestamp, Date, имя перечисления и имя Сущности)`);
  return undefined;
}

function checkSamePackage(
  source: ModelSource,
  designation: string,
  targetFile: SourceFile | undefined,
  entityFile: SourceFile,
  violations: string[],
): void {
  if (targetFile === undefined || targetFile.package === entityFile.package) return;
  violations.push(
    `тип ${designation} лежит в пакете ${targetFile.package}, а Сущность — в ${entityFile.package}: короткие имена типов разрешаются только внутри одного пакета`,
  );
}

/**
 * Файл модели каталога пакета модуля: существующий по адресу пространства
 * имён записи либо создаваемый с пакетом записи <проект>.<модель>.v1 —
 * даже когда модуль уже содержит пакеты других моделей проекта. Пакет
 * вне пространства имён проекта — отказ с именем чужого пакета. Каталог
 * совпадает с пакетом — правило PACKAGE_DIRECTORY_MATCH набора MINIMAL
 * закреплённого buf (решение 22 ADR).
 */
function modelFileTarget(source: ModelSource, namespace: ModuleNamespace): ModelFileTarget {
  const moduleFile = namespace.modelFilePath.slice('proto/'.length);
  if (source.files.some((file) => file.name === moduleFile)) {
    return { file: namespace.modelFilePath, createFile: false };
  }
  const packages = new Set(
    source.files.map((file) => file.package).filter((pkg) => pkg !== ''),
  );
  if (packages.size === 0) {
    return {
      violations: ['в модуле нет объявленного пакета — файл модели не создаётся; подготовьте модуль командой init'],
    };
  }
  const projectSegment = namespace.packageName.split('.')[0];
  const foreign = [...packages]
    .filter((pkg) => pkg.split('.')[0] !== projectSegment)
    .sort();
  if (foreign.length > 0) {
    return {
      violations: [
        `файлы модуля объявляют пакет ${foreign.join(', ')} вне пространства имён проекта ${projectSegment} — файл модели создаётся только в пространстве имён проекта ${projectSegment}`,
      ],
    };
  }
  return { file: namespace.modelFilePath, createFile: true, packageName: namespace.packageName };
}

// -- Планы из перечня изменений Модели проекта ------------------------------
//
// Commit строит планы по верхним узлам перечня: новая модель — файл со всем
// составом, удалённая — удаление файлов; добавленные узлы — действующими
// планами; изменённые и удалённые — планами изменения и удаления. Дети
// удалённого узла отдельных планов не получают. Порядок — файл новой модели,
// удаления, изменения Атрибутов, дополнения (решение 2 и 4 изменения
// project-model-commit).

/** Файл модели каталога пакета модели дерева. */
function modelFilePathOf(tree: ProjectModel, model: ModelNode): string {
  return ModuleNamespace.from(tree.name, model.name).modelFilePath;
}

/** Путь файла из дерева — относительно проекта: дескрипторы называют файлы
 *  относительно модуля, файлы модуля лежат под proto/. */
function projectFileOf(moduleFile: string): string {
  return moduleFile.startsWith('proto/') ? moduleFile : `proto/${moduleFile}`;
}

function addEntityPlanOf(tree: ProjectModel, node: EntityNode): AddEntityPlan {
  const file = modelFilePathOf(tree, node.parent);
  const createFile = !node.parent.files.some((name) => projectFileOf(name) === file);
  return {
    kind: 'add-entity',
    file,
    createFile,
    ...(createFile ? { packageName: node.parent.packageName } : {}),
    entityName: node.name,
  };
}

function addEnumPlanOf(tree: ProjectModel, node: EnumNode): AddEnumPlan {
  const file = modelFilePathOf(tree, node.parent);
  const createFile = !node.parent.files.some((name) => projectFileOf(name) === file);
  return {
    kind: 'add-enum',
    file,
    createFile,
    ...(createFile ? { packageName: node.parent.packageName } : {}),
    enumName: node.name,
    // Нулевое значение с префиксом перечисления — как у команд формирования.
    values: [
      { name: `${enumValuePrefix(node.name)}UNSPECIFIED`, number: 0 },
      ...node.children.map((value) => ({ name: value.name, number: value.number })),
    ],
  };
}

function createModelFilePlanOf(tree: ProjectModel, node: ModelNode): CreateModelFilePlan {
  const entities: CreateModelFilePlan['entities'] = node.children
    .filter((child): child is EntityNode => child.kind === 'entity')
    .map((child) => ({
      name: child.name,
      attributes: child.children.map((attribute) => ({
        name: attribute.name,
        type: attribute.type,
        optional: attribute.optional,
        number: attribute.number,
      })),
    }));
  const enums: CreateModelFilePlan['enums'] = node.children
    .filter((child): child is EnumNode => child.kind === 'enum')
    .map((child) => ({
      name: child.name,
      values: [
        { name: `${enumValuePrefix(child.name)}UNSPECIFIED`, number: 0 },
        ...child.children.map((value) => ({ name: value.name, number: value.number })),
      ],
    }));
  return {
    kind: 'create-model-file',
    file: modelFilePathOf(tree, node),
    packageName: node.packageName,
    entities,
    enums,
  };
}

/** Планы правки из перечня изменений Модели проекта — по верхним узлам. */
export function plansOfProjectModelChanges(
  tree: ProjectModel,
  changes: readonly ProjectModelChange[],
): readonly CommitEditPlan[] {
  const creates: CommitEditPlan[] = [];
  const removals: CommitEditPlan[] = [];
  const modifications: CommitEditPlan[] = [];
  const additions: CommitEditPlan[] = [];
  // План новой Сущности пишет её поле id — отдельного плана Атрибуту id нет.
  const addedEntityPaths = new Set(
    changes
      .filter((entry) => entry.action === 'добавлено' && entry.node.kind === 'entity')
      .map((entry) => entry.path),
  );
  let skipPrefix: string | null = null;
  for (const entry of changes) {
    if (skipPrefix !== null && entry.path.startsWith(skipPrefix)) {
      continue; // ребёнок узла, покрытого планом верхнего узла
    }
    skipPrefix = null;
    const node = entry.node;
    if (node.kind === 'project') {
      continue; // корень в перечень не входит
    }
    switch (node.kind) {
      case 'model': {
        if (entry.action === 'добавлено') {
          creates.push(createModelFilePlanOf(tree, node));
        } else {
          removals.push({ kind: 'remove-model-file', files: node.files.map(projectFileOf) });
        }
        skipPrefix = `${entry.path}/`;
        continue;
      }
      case 'entity': {
        if (entry.action === 'удалено') {
          removals.push({ kind: 'remove-entity', file: projectFileOf(node.file), entityName: node.name });
          skipPrefix = `${entry.path}/`;
        } else {
          additions.push(addEntityPlanOf(tree, node));
        }
        continue;
      }
      case 'enum': {
        if (entry.action === 'удалено') {
          removals.push({ kind: 'remove-enum', file: projectFileOf(node.file), enumName: node.name });
          skipPrefix = `${entry.path}/`;
        } else {
          additions.push(addEnumPlanOf(tree, node));
          // План перечисления пишет все значения дерева разом.
          skipPrefix = `${entry.path}/`;
        }
        continue;
      }
      case 'attribute': {
        const entity = node.parent;
        if (node.name === 'id' && addedEntityPaths.has(entity.path)) {
          continue; // поле id покрыто планом новой Сущности
        }
        if (entry.action === 'удалено') {
          removals.push({ kind: 'remove-attribute', file: projectFileOf(entity.file), entityName: entity.name, attributeName: node.name });
        } else if (entry.action === 'изменено') {
          modifications.push({
            kind: 'change-attribute',
            file: projectFileOf(entity.file),
            entityName: entity.name,
            attributeName: node.name,
            attributeType: node.type,
            optional: node.optional,
          });
        } else {
          additions.push({
            kind: 'add-attribute',
            file: projectFileOf(entity.file),
            entityName: entity.name,
            attributeName: node.name,
            attributeType: node.type,
            optional: node.optional,
            number: node.number,
          });
        }
        continue;
      }
      default: {
        const en = node.parent;
        if (entry.action === 'удалено') {
          removals.push({ kind: 'remove-enum-value', file: projectFileOf(en.file), enumName: en.name, valueName: node.name });
        } else {
          additions.push({ kind: 'add-enum-value', file: projectFileOf(en.file), enumName: en.name, valueName: node.name, number: node.number });
        }
      }
    }
  }
  return [...creates, ...removals, ...modifications, ...additions];
}

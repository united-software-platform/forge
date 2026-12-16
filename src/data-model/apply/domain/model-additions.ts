// Сравнение черновика с уже сгенерированным: дополнения — новые
// перечисления, значения с позицией черновика, Сущности и Атрибуты
// (только optional) — либо нарушения с файлом и строкой: обязательный
// Атрибут существующей Сущности, удаление, смена типа, смена
// обязательности, изменение порядка значений. Перечисление считается
// существующим, только если в базовом комплекте есть тип. Нарушения
// называют место черновика — строки берутся из источника модели.

import type {
  DomainAttribute,
  DomainEntity,
  DomainEnum,
  DomainModel,
  ModelSource,
  Violation,
} from '../../index.ts';
import { compareViolations } from '../../index.ts';
import { schemaName } from './naming.ts';
import { postgresColumnType } from './postgresql.ts';
import type { GeneratedContent } from './generated-changesets.ts';

/** Новое значение существующего перечисления: значение proto-именем
 *  и позиция по черновику — BEFORE следующего или AFTER предыдущего. */
export interface NewEnumValue {
  readonly typeName: string;
  readonly value: string;
  readonly position: { readonly kind: 'before' | 'after'; readonly ref: string };
}

/** Новый Атрибут существующей Сущности: только optional — колонка
 *  добавляется без NOT NULL. */
export interface AttributeAddition {
  readonly entityName: string;
  readonly attribute: DomainAttribute;
}

/** Дополнение mapping поисковой цели: Сущность существующего индекса
 *  и её новые Атрибуты — одним файлом на индекс. */
export interface MappingAddition {
  readonly entityName: string;
  readonly attributes: readonly DomainAttribute[];
}

/** Дополнения черновика к базовому комплекту. */
export interface ModelAdditions {
  /** Новые перечисления — используемые Атрибутами. */
  readonly enums: readonly DomainEnum[];
  /** Новые значения существующих перечислений — в порядке черновика. */
  readonly enumValues: readonly NewEnumValue[];
  /** Новые Сущности. */
  readonly entities: readonly DomainEntity[];
  /** Новые Атрибуты существующих Сущностей. */
  readonly attributes: readonly AttributeAddition[];
  /** Дополнения mapping по Сущностям базового комплекта. */
  readonly mapping: readonly MappingAddition[];
}

/** Исход сравнения: дополнения, дополнений нет или нарушения. */
export type AdditionsOutcome =
  | { readonly status: 'additions'; readonly additions: ModelAdditions }
  | { readonly status: 'none' }
  | { readonly status: 'violations'; readonly violations: readonly Violation[] };

/** Место объявления в черновике: файл и строка. */
interface DraftLocation {
  readonly file: string;
  readonly line: number;
}

/** Сравнивает черновик с уже сгенерированным базового комплекта. */
export function compareDraftWithGenerated(
  source: ModelSource,
  model: DomainModel,
  generated: GeneratedContent,
  enumTypeNames: ReadonlyMap<string, string>,
): AdditionsOutcome {
  const violations: Violation[] = [];
  const locations = draftLocations(source);

  const newEnums: DomainEnum[] = [];
  const newEnumValues: NewEnumValue[] = [];
  const newEntities: DomainEntity[] = [];
  const newAttributes: AttributeAddition[] = [];

  // Перечисления: существующий — тип в базовом комплекте; сравниваются
  // значения и их порядок, новые значения получают позицию черновика.
  for (const en of model.enums) {
    const typeName = schemaName(en.name);
    const generatedEnum = generated.enums.get(typeName);
    if (generatedEnum === undefined) {
      newEnums.push(en);
      continue;
    }
    compareEnumValues(en, generatedEnum, locations.enums.get(en.fullName), newEnumValues, violations);
  }
  for (const generatedEnum of generated.enums.values()) {
    const declared = model.enums.some((en) => schemaName(en.name) === generatedEnum.typeName);
    if (!declared) {
      violations.push(deletionViolation(`перечисление ${generatedEnum.typeName}`, 'типа'));
    }
  }

  // Сущности: существующая — таблица в базовом комплекте; сравниваются
  // колонки — тип и обязательность, новая колонка — только optional.
  for (const entity of model.entities) {
    const table = schemaName(entity.name);
    const generatedTable = generated.tables.get(table);
    if (generatedTable === undefined) {
      newEntities.push(entity);
      continue;
    }
    const entityAttributes = collectAttributeAdditions(entity, generatedTable, enumTypeNames, locations, violations);
    newAttributes.push(...entityAttributes);
  }
  for (const generatedTable of generated.tables.values()) {
    const declared = model.entities.some((entity) => schemaName(entity.name) === generatedTable.name);
    if (!declared) {
      violations.push(deletionViolation(`Сущность ${generatedTable.name}`, 'таблицы'));
    }
  }

  if (violations.length > 0) {
    violations.sort(compareViolations);
    return { status: 'violations', violations };
  }

  const usedEnums = new Set(newEnums.map((en) => en.fullName));
  void usedEnums;
  const mapping = buildMapping(newAttributes, generated);

  const hasAdditions =
    newEnums.length > 0 ||
    newEnumValues.length > 0 ||
    newEntities.length > 0 ||
    newAttributes.length > 0;
  if (!hasAdditions) {
    return { status: 'none' };
  }
  return {
    status: 'additions',
    additions: { enums: newEnums, enumValues: newEnumValues, entities: newEntities, attributes: newAttributes, mapping },
  };
}

/** Значения существующего перечисления: удаления, порядок, позиции новых. */
function compareEnumValues(
  en: { readonly name: string; readonly values: readonly string[] },
  generatedEnum: { readonly values: readonly string[] },
  location: DraftLocation | undefined,
  newEnumValues: NewEnumValue[],
  violations: Violation[],
): void {
  const draftValues = en.values;
  const baseValues = generatedEnum.values;
  const baseSet = new Set(baseValues);
  const draftSet = new Set(draftValues);

  for (const value of baseValues) {
    if (!draftSet.has(value)) {
      violations.push({
        file: location?.file ?? 'model.proto',
        line: location?.line ?? 0,
        message: `значение ${value} перечисления ${en.name} есть в базовом комплекте и отсутствует в черновике — удаление не поддерживается`,
      });
    }
  }

  // Порядок существующих значений черновика должен совпадать с базовым.
  const existingInDraftOrder = draftValues.filter((value) => baseSet.has(value));
  const expected = baseValues.filter((value) => draftSet.has(value));
  if (!sameSequence(existingInDraftOrder, expected)) {
    violations.push({
      file: location?.file ?? 'model.proto',
      line: location?.line ?? 0,
      message: `порядок значений перечисления ${en.name} отличается от базового комплекта — изменение порядка не поддерживается`,
    });
  }

  // Позиция нового значения: BEFORE ближайшего следующего существующего,
  // иначе AFTER ближайшего предыдущего — существующего или уже добавленного.
  for (let i = 0; i < draftValues.length; i++) {
    const value = draftValues[i];
    if (baseSet.has(value)) continue;
    let next: string | undefined = undefined;
    for (let j = i + 1; j < draftValues.length; j++) {
      if (baseSet.has(draftValues[j])) {
        next = draftValues[j];
        break;
      }
    }
    if (next !== undefined) {
      newEnumValues.push({ typeName: schemaName(en.name), value, position: { kind: 'before', ref: next } });
      continue;
    }
    let previous: string | undefined = undefined;
    for (let j = i - 1; j >= 0; j--) {
      previous = draftValues[j];
      break;
    }
    if (previous === undefined) {
      violations.push({
        file: location?.file ?? 'model.proto',
        line: location?.line ?? 0,
        message: `значение ${value} перечисления ${en.name} не имеет опоры позиции — перед ним в черновике нет значений`,
      });
      continue;
    }
    newEnumValues.push({ typeName: schemaName(en.name), value, position: { kind: 'after', ref: previous } });
  }
}

/** Колонки существующей таблицы: новые Атрибуты и нарушения существующих. */
function collectAttributeAdditions(
  entity: DomainEntity,
  generatedTable: { readonly name: string; readonly columns: readonly { readonly name: string; readonly type: string; readonly optional: boolean }[] },
  enumTypeNames: ReadonlyMap<string, string>,
  locations: DraftLocations,
  violations: Violation[],
): AttributeAddition[] {
  const entityLocation = locations.entities.get(entity.name);
  const columns = new Map(generatedTable.columns.map((column) => [column.name, column]));
  const attributeNames = new Set(entity.attributes.map((attribute) => attribute.name));
  const additions: AttributeAddition[] = [];

  for (const column of generatedTable.columns) {
    if (!attributeNames.has(column.name)) {
      violations.push({
        file: entityLocation?.file ?? 'model.proto',
        line: entityLocation?.line ?? 0,
        message: `Атрибут ${column.name} Сущности ${entity.name} есть в базовом комплекте и отсутствует в черновике — удаление не поддерживается`,
      });
    }
  }

  for (const attribute of entity.attributes) {
    const column = columns.get(attribute.name);
    const location = locations.attributes.get(`${entity.name}.${attribute.name}`);
    if (column === undefined) {
      if (!attribute.optional) {
        violations.push({
          file: location?.file ?? entityLocation?.file ?? 'model.proto',
          line: location?.line ?? entityLocation?.line ?? 0,
          message: `новый Атрибут ${attribute.name} Сущности ${entity.name} обязателен — колонка добавляется только с optional`,
        });
        continue;
      }
      additions.push({ entityName: entity.name, attribute });
      continue;
    }
    const expectedType = postgresColumnType(attribute.type, enumTypeNames);
    if (expectedType !== column.type) {
      violations.push({
        file: location?.file ?? entityLocation?.file ?? 'model.proto',
        line: location?.line ?? entityLocation?.line ?? 0,
        message: `тип Атрибута ${attribute.name} Сущности ${entity.name} изменён: в базовом комплекте ${column.type}, в черновике ${expectedType}`,
      });
    }
    if (attribute.optional !== column.optional) {
      violations.push({
        file: location?.file ?? entityLocation?.file ?? 'model.proto',
        line: location?.line ?? entityLocation?.line ?? 0,
        message: `обязательность Атрибута ${attribute.name} Сущности ${entity.name} изменена: в базовом комплекте ${column.optional ? 'optional' : 'NOT NULL'}, в черновике ${attribute.optional ? 'optional' : 'NOT NULL'}`,
      });
    }
  }
  return additions;
}

/** Дополнения mapping: Сущности базового комплекта с новыми Атрибутами. */
function buildMapping(
  attributes: readonly AttributeAddition[],
  generated: GeneratedContent,
): MappingAddition[] {
  const byEntity = new Map<string, DomainAttribute[]>();
  for (const addition of attributes) {
    const table = schemaName(addition.entityName);
    if (!generated.tables.has(table)) continue; // новая Сущность — полный Index JSON
    const list = byEntity.get(addition.entityName) ?? [];
    list.push(addition.attribute);
    byEntity.set(addition.entityName, list);
  }
  return [...byEntity.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([entityName, entityAttributes]) => ({ entityName, attributes: entityAttributes }));
}

/** Места объявлений черновика: Сущности, перечисления и Атрибуты. */
interface DraftLocations {
  readonly entities: ReadonlyMap<string, DraftLocation>;
  readonly enums: ReadonlyMap<string, DraftLocation>;
  readonly attributes: ReadonlyMap<string, DraftLocation>;
}

function draftLocations(source: ModelSource): DraftLocations {
  const entities = new Map<string, DraftLocation>();
  const enums = new Map<string, DraftLocation>();
  const attributes = new Map<string, DraftLocation>();
  for (const file of source.files) {
    for (const message of file.messages) {
      if (message.name.endsWith('Id')) continue; // сообщения-идентификаторы — не Сущности
      entities.set(message.name, { file: file.name, line: message.line });
      for (const field of message.fields) {
        attributes.set(`${message.name}.${field.name}`, { file: file.name, line: field.line });
      }
    }
    for (const en of file.enums) {
      enums.set(en.fullName, { file: file.name, line: en.line });
    }
  }
  return { entities, enums, attributes };
}

/** Нарушение удаления элемента, которого в черновике нет: места в черновике
 *  у него нет — файл модуля со строкой 0. */
function deletionViolation(what: string, kind: string): Violation {
  return {
    file: 'model.proto',
    line: 0,
    message: `${what} есть в базовом комплекте и отсутствует в черновике — удаление ${kind} не поддерживается`,
  };
}

function sameSequence(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((value, index) => value === b[index]);
}

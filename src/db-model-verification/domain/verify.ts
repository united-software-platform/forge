// Правило сверки — чистая функция Домена (D2): сравнивает ожидаемый образ черновика
// с прочитанным образом базы данных, ничего не зная о целевых системах.
// Обязательность сравнивается, когда выражена с обеих сторон; идентификатор и ссылка —
// когда их несут обе стороны (реляционная цель, поисковая их не выражает).

import type { Difference } from './difference.ts';
import type {
  ImageAttribute,
  ImageEntity,
  ImageEnumType,
  ReferenceValue,
  TargetImage,
} from './image.ts';
import {
  identifierLabel,
  identifiersEqual,
  referenceLabel,
  referencesEqual,
} from './image.ts';

/** Сверяет два образа цели и возвращает расхождения со подписями сторон для отчёта. */
export function verify(expected: TargetImage, actual: TargetImage): readonly Difference[] {
  const differences: Difference[] = [];

  const actualEntities = new Map(actual.entities.map((entity) => [entity.name, entity]));
  for (const entity of expected.entities) {
    const read = actualEntities.get(entity.name);
    if (read === undefined) {
      differences.push({ kind: 'entityMissing', object: entity.name });
    } else {
      differences.push(...verifyEntity(entity, read));
    }
  }

  const expectedNames = new Set(expected.entities.map((entity) => entity.name));
  for (const entity of actual.entities) {
    if (!expectedNames.has(entity.name)) {
      differences.push({ kind: 'entityExtra', object: entity.name });
    }
  }

  differences.push(...verifyEnumTypes(expected.enumTypes, actual.enumTypes));
  return differences;
}

function verifyEntity(expected: ImageEntity, actual: ImageEntity): Difference[] {
  const differences: Difference[] = [];
  const objectOf = (attributeName: string): string => `${expected.name}.${attributeName}`;

  const actualAttributes = new Map(actual.attributes.map((a) => [a.name, a]));
  for (const attribute of expected.attributes) {
    const read = actualAttributes.get(attribute.name);
    if (read === undefined) {
      differences.push({
        kind: 'attributeMissing',
        object: objectOf(attribute.name),
        draft: attributeDraftLabel(attribute),
      });
    } else {
      differences.push(...verifyAttribute(objectOf(attribute.name), attribute, read));
    }
  }

  const expectedAttributes = new Set(expected.attributes.map((a) => a.name));
  for (const attribute of actual.attributes) {
    if (!expectedAttributes.has(attribute.name)) {
      differences.push({ kind: 'attributeExtra', object: objectOf(attribute.name) });
    }
  }

  return differences;
}

/** Подпись отсутствующего в базе Атрибута: тип с отметкой «допускает NULL». */
function attributeDraftLabel(attribute: ImageAttribute): string {
  if (attribute.nullable?.value === true) {
    return `${attribute.type.label}, допускает NULL`;
  }
  return attribute.type.label;
}

function verifyAttribute(
  object: string,
  expected: ImageAttribute,
  actual: ImageAttribute,
): Difference[] {
  const differences: Difference[] = [];

  if (expected.type.key !== actual.type.key) {
    differences.push({
      kind: 'typeMismatch',
      object,
      draft: expected.type.label,
      base: actual.type.label,
    });
  }

  if (
    expected.nullable !== undefined &&
    actual.nullable !== undefined &&
    expected.nullable.value !== actual.nullable.value
  ) {
    differences.push({
      kind: 'nullableMismatch',
      object,
      draft: expected.nullable.label,
      base: actual.nullable.label,
    });
  }

  if (
    expected.identifier !== undefined &&
    actual.identifier !== undefined &&
    !identifiersEqual(expected.identifier, actual.identifier)
  ) {
    differences.push({
      kind: 'identifierMismatch',
      object,
      draft: identifierLabel(expected.identifier),
      base: identifierLabel(actual.identifier),
    });
  }

  if (!referencesCompatible(expected.reference, actual.reference)) {
    differences.push({
      kind: 'referenceMismatch',
      object,
      ...(expected.reference === undefined
        ? {}
        : { draft: referenceLabel(expected.reference) }),
      base: actual.reference === undefined
        ? 'внешнего ключа нет'
        : referenceLabel(actual.reference),
    });
  }

  return differences;
}

/** Ссылки совместимы: обе без ссылки — равны; иначе равны только одинаковые ссылки. */
function referencesCompatible(
  draft: ReferenceValue | undefined,
  base: ReferenceValue | undefined,
): boolean {
  if (draft === undefined && base === undefined) return true;
  if (draft === undefined) return base !== undefined && base.kind === 'none';
  if (base === undefined) return false;
  return referencesEqual(draft, base);
}

function verifyEnumTypes(
  expected: readonly ImageEnumType[],
  actual: readonly ImageEnumType[],
): Difference[] {
  const differences: Difference[] = [];

  const actualEnums = new Map(actual.map((en) => [en.name, en]));
  for (const en of expected) {
    const read = actualEnums.get(en.name);
    if (read === undefined) {
      differences.push({ kind: 'enumMismatch', object: en.name, draft: en.values.join(', ') });
    } else if (en.values.join('\u{0}') !== read.values.join('\u{0}')) {
      differences.push({
        kind: 'enumMismatch',
        object: en.name,
        draft: en.values.join(', '),
        base: read.values.join(', '),
      });
    }
  }

  const expectedNames = new Set(expected.map((en) => en.name));
  for (const en of actual) {
    if (!expectedNames.has(en.name)) {
      differences.push({ kind: 'enumMismatch', object: en.name, base: en.values.join(', ') });
    }
  }

  return differences;
}

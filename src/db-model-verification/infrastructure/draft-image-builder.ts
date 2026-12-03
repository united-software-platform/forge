// Построитель ожидаемого образа черновика (D2): Модель данных и цель -> образ
// цели. Имена — toSnakeCase, ключи типов — прямым словарём src/target-dictionary/,
// тем же, которым пользуются адаптеры вывода: равенство при сверке — прямое
// преобразование даёт значение из базы. Для opensearch остаются только имена
// и ключи типов: цель не выражает обязательность, ключи и перечисления.

import type {
  AttributeType,
  DomainAttribute,
  DomainEntity,
  DomainModel,
} from '../../data-model/domain/model.ts';
import { toSnakeCase } from '../../data-model/domain/naming.ts';
import { postgresColumnType } from '../../target-dictionary/postgresql.ts';
import { opensearchPropertyType } from '../../target-dictionary/opensearch.ts';
import type {
  DraftImageBuilder,
  VerificationTarget,
} from '../application/contracts.ts';
import type { ImageAttribute, ImageEntity, TargetImage, TypeValue } from '../domain/image.ts';
import { opensearchPropertySignature } from './opensearch/property-signature.ts';

export class ModelDraftImageBuilder implements DraftImageBuilder {
  build(model: DomainModel, target: VerificationTarget): TargetImage {
    return target === 'postgresql' ? postgresqlImage(model) : opensearchImage(model);
  }
}

function postgresqlImage(model: DomainModel): TargetImage {
  const enumTypeNames = usedEnumTypeNames(model);
  const entities = model.entities
    .map((entity) => postgresqlEntity(entity, enumTypeNames))
    .sort(byName);
  const enumTypes = model.enums
    .filter((en) => enumTypeNames.has(en.fullName))
    .map((en) => ({ name: toSnakeCase(en.name), values: en.values }))
    .sort(byName);
  return { entities, enumTypes };
}

function postgresqlEntity(
  entity: DomainEntity,
  enumTypeNames: ReadonlyMap<string, string>,
): ImageEntity {
  const attributes: ImageAttribute[] = entity.attributes.map((attribute, index) => ({
    name: attribute.name,
    type: postgresqlType(attribute, enumTypeNames),
    nullable: {
      value: attribute.optional,
      label: attribute.optional ? 'допускает NULL' : 'обязательный',
    },
    identifier: index === 0 ? { kind: 'identifier' } : { kind: 'none' },
    ...(index > 0 && attribute.type.kind === 'identifier'
      ? { reference: { kind: 'reference', target: referenceTarget(attribute) } as const }
      : {}),
  }));
  return { name: toSnakeCase(entity.name), attributes: attributes.sort(byName) };
}

function postgresqlType(
  attribute: DomainAttribute,
  enumTypeNames: ReadonlyMap<string, string>,
): TypeValue {
  return {
    key: postgresColumnType(attribute.type, enumTypeNames),
    label: draftTypeLabel(attribute.type, enumKeyOf(attribute.type, enumTypeNames)),
  };
}

function opensearchImage(model: DomainModel): TargetImage {
  const entities = model.entities
    .map((entity) => ({
      name: toSnakeCase(entity.name),
      attributes: entity.attributes
        .map((attribute) => ({
          name: attribute.name,
          type: {
            ...opensearchPropertySignature(opensearchPropertyType(attribute.type)),
            label: draftTypeLabel(attribute.type, osEnumKey(attribute.type)),
          },
        }))
        .sort(byName),
    }))
    .sort(byName);
  return { entities, enumTypes: [] };
}

/** Подпись типа в терминах модели: string, enum order_status, uuid, Timestamp, Date. */
function draftTypeLabel(type: AttributeType, enumKey: string): string {
  switch (type.kind) {
    case 'scalar':
      return type.scalar;
    case 'enum':
      return `enum ${enumKey}`;
    case 'identifier':
      return 'uuid';
    case 'timestamp':
      return 'Timestamp';
    case 'date':
      return 'Date';
  }
}

function enumKeyOf(type: AttributeType, enumTypeNames: ReadonlyMap<string, string>): string {
  return type.kind === 'enum'
    ? (enumTypeNames.get(type.enumFullName) ?? toSnakeCase(type.enumFullName.split('.').pop() ?? ''))
    : '';
}

function osEnumKey(type: AttributeType): string {
  return type.kind === 'enum'
    ? toSnakeCase(type.enumFullName.split('.').pop() ?? '')
    : '';
}

/** Таблица цели ссылки: forge.example.CustomerId -> customer. */
function referenceTarget(attribute: DomainAttribute): string {
  const lastSegment = attribute.type.kind === 'identifier'
    ? attribute.type.idMessageFullName.split('.').pop() ?? ''
    : '';
  return toSnakeCase(lastSegment.replace(/Id$/, ''));
}

/** Полные имена используемых Атрибутами перечислений -> имена типов PostgreSQL. */
function usedEnumTypeNames(model: DomainModel): Map<string, string> {
  const used = new Set<string>();
  for (const entity of model.entities) {
    for (const attribute of entity.attributes) {
      if (attribute.type.kind === 'enum') {
        used.add(attribute.type.enumFullName);
      }
    }
  }
  const names = new Map<string, string>();
  for (const en of model.enums) {
    if (used.has(en.fullName)) {
      names.set(en.fullName, toSnakeCase(en.name));
    }
  }
  return names;
}

function byName(a: { readonly name: string }, b: { readonly name: string }): number {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

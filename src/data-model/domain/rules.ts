// Правила Домена: словарь типов, идентификатор и ссылка, охват Сущностей,
// имена и обязательность, нулевое значение enum, уникальность коротких имён
// Сущностей и перечислений во всех пакетах модуля. Всё вне правил —
// Нарушение.

import type {
  AttributeType,
  DomainAttribute,
  DomainEntity,
  DomainEnum,
  DomainModel,
} from './model.ts';
import type { ModelSource, SourceEnum, SourceField, SourceMessage } from './source.ts';
import type { Violation } from './violation.ts';
import { compareViolations } from './violation.ts';

const TIMESTAMP_TYPE = '.google.protobuf.Timestamp';
const DATE_TYPE = '.google.type.Date';

/** Скалярные типы закрытого словаря: proto-имя -> имя словаря. */
const SCALAR_TYPES: Readonly<Record<string, AttributeScalar>> = {
  TYPE_STRING: 'string',
  TYPE_INT32: 'int32',
  TYPE_INT64: 'int64',
  TYPE_FLOAT: 'float',
  TYPE_DOUBLE: 'double',
  TYPE_BOOL: 'bool',
  TYPE_BYTES: 'bytes',
};

type AttributeScalar = Extract<AttributeType, { kind: 'scalar' }>['scalar'];

/** Сообщение-идентификатор: имя <Имя>Id и единственное поле value типа string. */
export function isIdentifierMessage(message: SourceMessage): boolean {
  return (
    message.name.endsWith('Id') &&
    message.fields.length === 1 &&
    message.fields[0].name === 'value' &&
    message.fields[0].type === 'TYPE_STRING' &&
    !message.fields[0].inOneof
  );
}

/** Полное имя сообщения-идентификатора Сущности: forge.example.OrderId. */
export function idMessageOfEntity(entityFullName: string): string {
  return `${entityFullName}Id`;
}

export interface BuildModelResult {
  readonly model: DomainModel;
  readonly violations: readonly Violation[];
}

/**
 * Строит Доменную модель из разобранного модуля, собирая все нарушения.
 * Модель канонизируется: результат не зависит от порядка объявлений.
 */
export function buildModel(source: ModelSource): BuildModelResult {
  const violations: Violation[] = [];
  const files = [...source.files].sort((a, b) => (a.name < b.name ? -1 : 1));

  // Первый проход: сообщения-идентификаторы, кандидаты Сущностей, перечисления.
  const idMessages = new Set<string>(); // полные имена сообщений-идентификаторов
  const entityMessages: { file: string; message: SourceMessage }[] = [];
  const enums = new Map<string, SourceEnum>(); // полное имя -> перечисление
  const enumDeclarations: { file: string; en: SourceEnum }[] = [];

  for (const file of files) {
    for (const message of file.messages) {
      if (isIdentifierMessage(message)) {
        idMessages.add(message.fullName);
      } else {
        entityMessages.push({ file: file.name, message });
      }
    }
    for (const en of file.enums) {
      enums.set(en.fullName, en);
      enumDeclarations.push({ file: file.name, en });
    }
  }

  // Имена элементов схемы уникальны во всех пакетах модуля: имена таблицы,
  // типа и индекса выводятся из короткого имени — повтор в другом пакете
  // дал бы коллизию на цели потребителя. Нарушение называет оба объявления.
  const schemaNames = new Map<
    string,
    { readonly kind: 'Сущность' | 'перечисление'; readonly file: string; readonly line: number }[]
  >();
  const declareSchemaName = (
    name: string,
    declaration: { readonly kind: 'Сущность' | 'перечисление'; readonly file: string; readonly line: number },
  ): void => {
    const list = schemaNames.get(name);
    if (list === undefined) {
      schemaNames.set(name, [declaration]);
    } else {
      list.push(declaration);
    }
  };
  for (const { file, message } of entityMessages) {
    declareSchemaName(message.name, { kind: 'Сущность', file, line: message.line });
  }
  for (const { file, en } of enumDeclarations) {
    declareSchemaName(en.name, { kind: 'перечисление', file, line: en.line });
  }
  for (const [name, declarations] of schemaNames) {
    if (declarations.length < 2) continue;
    const [first, ...rest] = declarations;
    for (const duplicate of rest) {
      const wasDeclared = first.kind === 'Сущность' ? 'объявлена' : 'объявлено';
      violations.push({
        file: duplicate.file,
        line: duplicate.line,
        message:
          `Имя элемента схемы ${name} занято: ${first.kind} уже ${wasDeclared} в ${first.file}:${first.line}, ` +
          `здесь — ${duplicate.kind} — короткие имена Сущностей и перечислений уникальны во всех пакетах модуля`,
      });
    }
  }

  const entityFullNames = new Set(
    entityMessages.map(({ message }) => message.fullName),
  );
  const entities: DomainEntity[] = [];

  for (const { file, message } of entityMessages) {
    // Идентификатор: первое поле id с типом сообщения-идентификатора <Имя>Id.
    const idField = message.fields[0];
    const expectedIdMessage = idMessageOfEntity(message.fullName);
    if (
      idField === undefined ||
      idField.name !== 'id' ||
      idField.type !== 'TYPE_MESSAGE' ||
      idField.typeName !== `.${expectedIdMessage}` ||
      !idMessages.has(expectedIdMessage)
    ) {
      violations.push({
        file,
        line: message.line,
        message: `Сущность ${message.name} без идентификатора: первое поле должно быть id с типом сообщения-идентификатора ${message.name}Id`,
      });
      continue;
    }

    const attributes: DomainAttribute[] = [];
    let firstField = true;

    for (const field of message.fields) {
      // Ссылка: тип сообщения-идентификатора должен иметь Сущность в модели.
      if (
        field !== idField &&
        field.type === 'TYPE_MESSAGE' &&
        field.typeName !== undefined &&
        idMessages.has(field.typeName.slice(1)) &&
        !entityFullNames.has(field.typeName.slice(1, -2))
      ) {
        violations.push({
          file,
          line: field.line,
          message: `Атрибут ${field.name}: ссылка на неизвестную Сущность — сообщению ${field.typeName.slice(1)} нет соответствующей Сущности в модели`,
        });
        continue;
      }

      const attribute = classifyField(field, file, idMessages, enums, violations);
      if (attribute === undefined) continue; // нарушение уже записано
      if (firstField) {
        firstField = false; // первое поле — проверенный идентификатор
      }
      attributes.push(attribute);
    }

    entities.push({
      name: message.name,
      fullName: message.fullName,
      attributes: canonicalAttributes(attributes),
    });
  }

  const domainEnums: DomainEnum[] = [...enums.values()]
    .map((en) => ({
      name: en.name,
      fullName: en.fullName,
      // Нулевое значение (..._UNSPECIFIED) в тип не входит.
      values: en.values.filter((v) => v.number !== 0).map((v) => v.name),
    }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  const model: DomainModel = {
    entities: entities.sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    ),
    enums: domainEnums,
  };

  violations.sort(compareViolations);
  return { model, violations };
}

/** Канонический порядок атрибутов: id первым, остальные по алфавиту имени. */
function canonicalAttributes(
  attributes: readonly DomainAttribute[],
): readonly DomainAttribute[] {
  if (attributes.length === 0) return attributes;
  const [id, ...rest] = attributes;
  return [id, ...rest.sort((a, b) => (a.name < b.name ? -1 : 1))];
}

/** Классифицирует поле по закрытому словарю; вне словаря — Нарушение. */
function classifyField(
  field: SourceField,
  file: string,
  idMessages: ReadonlySet<string>,
  enums: ReadonlyMap<string, SourceEnum>,
  violations: Violation[],
): DomainAttribute | undefined {
  if (field.mapEntryTarget) {
    violations.push({
      file,
      line: field.line,
      message: `Атрибут ${field.name}: map не поддерживается закрытым словарём типов`,
    });
    return undefined;
  }

  if (field.label === 'LABEL_REPEATED') {
    violations.push({
      file,
      line: field.line,
      message: `Атрибут ${field.name}: список (repeated) не поддерживается закрытым словарём типов`,
    });
    return undefined;
  }

  // Синтетический oneof поля с optional распознаётся по proto3Optional и допустим.
  if (field.inOneof && !field.proto3Optional) {
    violations.push({
      file,
      line: field.line,
      message: `Атрибут ${field.name}: oneof не поддерживается закрытым словарём типов`,
    });
    return undefined;
  }

  let type: AttributeType | undefined;

  if (field.type === 'TYPE_MESSAGE') {
    const typeName = field.typeName ?? '';
    if (typeName === TIMESTAMP_TYPE) {
      type = { kind: 'timestamp' };
    } else if (typeName === DATE_TYPE) {
      type = { kind: 'date' };
    } else if (idMessages.has(typeName.slice(1))) {
      type = { kind: 'identifier', idMessageFullName: typeName.slice(1) };
    } else {
      violations.push({
        file,
        line: field.line,
        message: `Атрибут ${field.name}: тип сообщения ${typeName || '<не задан>'} вне словаря (вложенные структуры не поддерживаются)`,
      });
      return undefined;
    }
  } else if (field.type === 'TYPE_ENUM') {
    const typeName = field.typeName ?? '';
    if (!enums.has(typeName.slice(1))) {
      violations.push({
        file,
        line: field.line,
        message: `Атрибут ${field.name}: перечисление ${typeName || '<не задано>'} не найдено в модуле`,
      });
      return undefined;
    }
    type = { kind: 'enum', enumFullName: typeName.slice(1) };
  } else {
    const scalar = SCALAR_TYPES[field.type];
    if (scalar === undefined) {
      violations.push({
        file,
        line: field.line,
        message: `Атрибут ${field.name}: тип ${field.type.replace(/^TYPE_/, '').toLowerCase()} вне словаря типов`,
      });
      return undefined;
    }
    type = { kind: 'scalar', scalar };
  }

  return { name: field.name, type, optional: field.proto3Optional === true };
}

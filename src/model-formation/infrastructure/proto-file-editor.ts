// Текстовые правки proto-файла — Anti-Corruption Layer записи: как выглядят
// поле, значение, блоки объявления и импорт, и как строки вставляются
// в файл. Редактор не знает плана правки и buf — только текст и номера строк (D6, D7).

import type { AttributeType } from '../../data-model/domain/model.ts';
import type { EnumValueEntry } from '../domain/plan.ts';

const TIMESTAMP_IMPORT = 'google/protobuf/timestamp.proto';
const DATE_IMPORT = 'google/type/date.proto';

/** Тип поля proto для типа Атрибута и импорт, которого может требовать тип (D7). */
export function protoFieldTypeOf(attributeType: AttributeType): {
  readonly text: string;
  readonly importPath?: string;
} {
  switch (attributeType.kind) {
    case 'scalar':
      return { text: attributeType.scalar };
    case 'timestamp':
      return { text: 'google.protobuf.Timestamp', importPath: TIMESTAMP_IMPORT };
    case 'date':
      return { text: 'google.type.Date', importPath: DATE_IMPORT };
    case 'enum':
      return { text: shortName(attributeType.enumFullName) };
    case 'identifier':
      return { text: shortName(attributeType.idMessageFullName) };
  }
}

function shortName(fullName: string): string {
  const parts = fullName.split('.');
  return parts[parts.length - 1];
}

/** Строка поля внутри сообщения: два пробела отступа, номер, флаг optional. */
export function attributeFieldLine(
  attributeType: AttributeType,
  name: string,
  number: number,
  optional: boolean,
): string {
  const { text } = protoFieldTypeOf(attributeType);
  return `  ${optional ? 'optional ' : ''}${text} ${name} = ${number};`;
}

/** Строка значения перечисления: два пробела отступа и номер. */
export function enumValueLine(entry: EnumValueEntry): string {
  return `  ${entry.name} = ${entry.number};`;
}

/** Блоки Сущности: сообщение-идентификатор и сообщение с полем id. */
export function entityDeclarationLines(entityName: string): readonly string[] {
  return [
    `message ${entityName}Id {`,
    '  string value = 1;',
    '}',
    '',
    `message ${entityName} {`,
    `  ${entityName}Id id = 1;`,
    '}',
  ];
}

/** Блок перечисления: нулевое значение первым, переданные — по номерам. */
export function enumDeclarationLines(
  enumName: string,
  values: readonly EnumValueEntry[],
): readonly string[] {
  return [
    `enum ${enumName} {`,
    ...values.map((entry) => enumValueLine(entry)),
    '}',
  ];
}

/** Заголовок создаваемого model.proto: синтаксис и пакет. */
export function modelFileHeader(packageName: string): string {
  return `syntax = "proto3";\n\npackage ${packageName};\n`;
}

/** Вставляет строки перед строкой line (1-based). */
export function insertLinesBefore(
  content: string,
  line: number,
  lines: readonly string[],
): string {
  const split = content.split('\n');
  split.splice(Math.min(Math.max(line - 1, 0), split.length), 0, ...lines);
  return split.join('\n');
}

/** Дописывает блок объявления в конец файла с пустой строкой перед ним. */
export function appendDeclaration(
  content: string,
  declaration: readonly string[],
): string {
  const trimmed = content.replace(/\n+$/, '');
  return `${trimmed}\n\n${declaration.join('\n')}\n`;
}

/**
 * Импорт после последнего импорта, а если импортов нет — после пакета
 * через пустую строку (D6). lastImportEndLine и packageEndLine — 1-based,
 * строки конца соответствующих объявлений.
 */
export function insertImport(
  content: string,
  importPath: string,
  lastImportEndLine: number | undefined,
  packageEndLine: number | undefined,
): string {
  const line = `import "${importPath}";`;
  if (lastImportEndLine !== undefined) {
    return insertLinesBefore(content, lastImportEndLine + 1, [line]);
  }
  if (packageEndLine !== undefined) {
    return insertLinesBefore(content, packageEndLine + 1, ['', line]);
  }
  return insertLinesBefore(content, 1, [line, '']);
}

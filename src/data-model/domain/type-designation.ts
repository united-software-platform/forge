// Общая часть разбора обозначения типа Атрибута: скаляры словаря, Timestamp
// и Date. Именованные типы — перечисление и Сущность — общей частью
// не разбираются: их разрешает потребитель по своему материалу — формирование
// по черновику, действия Модели проекта по дереву (решение 3 изменения
// project-model-actions).

import type { AttributeType, ScalarType } from './model.ts';

/** Скаляры закрытого словаря типов. */
const SCALARS: ReadonlySet<string> = new Set([
  'string',
  'int32',
  'int64',
  'float',
  'double',
  'bool',
  'bytes',
]);

/** Разбирает общую часть обозначения типа: скаляр словаря, `Timestamp`,
 *  `Date`. Иное обозначение — null: имена перечислений и Сущностей
 *  разрешает потребитель. */
export function parseCommonTypeDesignation(designation: string): AttributeType | null {
  if (SCALARS.has(designation)) {
    return { kind: 'scalar', scalar: designation as ScalarType };
  }
  if (designation === 'Timestamp') {
    return { kind: 'timestamp' };
  }
  if (designation === 'Date') {
    return { kind: 'date' };
  }
  return null;
}

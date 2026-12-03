// Прямой словарь типов: тип Атрибута Модели данных -> тип поля OpenSearch.
// Один источник прямого преобразования для адаптера вывода и сверки (D1):
// равенство при сверке — прямое преобразование даёт значение из базы.

import type { AttributeType } from '../data-model/domain/model.ts';

/** Отображение типа словаря в тип поля OpenSearch. */
export function opensearchPropertyType(type: AttributeType): unknown {
  switch (type.kind) {
    case 'identifier':
    case 'enum':
      return { type: 'keyword' };
    case 'scalar':
      switch (type.scalar) {
        case 'string':
          return { type: 'text', fields: { keyword: { type: 'keyword' } } };
        case 'int32':
          return { type: 'integer' };
        case 'int64':
          return { type: 'long' };
        case 'float':
          return { type: 'float' };
        case 'double':
          return { type: 'double' };
        case 'bool':
          return { type: 'boolean' };
        case 'bytes':
          return { type: 'binary' };
      }
    case 'timestamp':
    case 'date':
      return { type: 'date' };
  }
}

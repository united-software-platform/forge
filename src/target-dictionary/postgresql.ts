// Прямой словарь типов: тип Атрибута Модели данных -> тип колонки PostgreSQL.
// Один источник прямого преобразования для адаптера вывода и сверки (D1):
// равенство при сверке — прямое преобразование даёт значение из базы.

import type { AttributeType } from '../data-model/domain/model.ts';
import { toSnakeCase } from '../data-model/domain/naming.ts';

/** Отображение типа словаря в тип колонки PostgreSQL. */
export function postgresColumnType(type: AttributeType, enumTypeNames: ReadonlyMap<string, string>): string {
  switch (type.kind) {
    case 'identifier':
      return 'uuid';
    case 'enum':
      return enumTypeNames.get(type.enumFullName) ?? toSnakeCase(type.enumFullName.split('.').pop() ?? '');
    case 'scalar':
      return POSTGRES_SCALARS[type.scalar];
    case 'timestamp':
      return 'timestamptz';
    case 'date':
      return 'date';
  }
}

const POSTGRES_SCALARS: Readonly<Record<string, string>> = {
  string: 'text',
  int32: 'integer',
  int64: 'bigint',
  float: 'real',
  double: 'double precision',
  bool: 'boolean',
  bytes: 'bytea',
};

// Словарь имён типов перечислений: полное имя модели -> имя типа схемы БД,
// по алфавиту имени типа. Один источник для адаптера вывода, сравнения
// черновика с уже сгенерированным и чтения сгенерированного.

import type { DomainModel } from '../../index.ts';
import { schemaName } from './naming.ts';

/** Имена типов используемых перечислений — по алфавиту имени типа. */
export function collectUsedEnumTypeNames(model: DomainModel): Map<string, string> {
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
      names.set(en.fullName, schemaName(en.name));
    }
  }
  return new Map(
    [...names.entries()].sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0)),
  );
}

// Ключ типа поля OpenSearch из свойства mapping (D4): text ровно с одним
// подключом keyword типа keyword даёт text+keyword; text без такого подключа —
// ключ text с подписью «text без подключа keyword»; прочее — тип с отсортированными
// подключами. Одна функция для ожидаемого образа и читателя _mapping.

import type { TypeValue } from '../../domain/image.ts';

export function opensearchPropertySignature(property: unknown): TypeValue {
  const props = isRecord(property) ? property : {};
  const type =
    typeof props.type === 'string' && props.type !== '' ? props.type : 'object';
  const entries = isRecord(props.fields)
    ? Object.entries(props.fields)
        .map(([name, sub]) => [
          name,
          isRecord(sub) && typeof sub.type === 'string' && sub.type !== ''
            ? sub.type
            : 'object',
        ] as const)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    : [];
  const hasKeyword = entries.some(
    ([name, subType]) => name === 'keyword' && subType === 'keyword',
  );

  if (type === 'text' && hasKeyword && entries.length === 1) {
    return { key: 'text+keyword', label: 'text' };
  }
  if (type === 'text') {
    return {
      key: entries.length === 0 ? 'text' : subfieldKey('text', entries),
      label: 'text без подключа keyword',
    };
  }
  if (entries.length === 0) {
    return { key: type, label: type };
  }
  return { key: subfieldKey(type, entries), label: subfieldLabel(type, entries) };
}

function subfieldKey(type: string, entries: readonly (readonly [string, string])[]): string {
  return `${type}+${entries.map(([name, subType]) => `${name}:${subType}`).join(', ')}`;
}

function subfieldLabel(type: string, entries: readonly (readonly [string, string])[]): string {
  return `${type} (${entries.map(([name, subType]) => `${name}:${subType}`).join(', ')})`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

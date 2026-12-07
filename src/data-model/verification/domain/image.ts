// Образ цели — нейтральная структура, к которой сверка приводит обе стороны (D2):
// ожидаемый образ черновика и прочитанный образ базы данных в одних терминах.
// Домен не знает о целевых системах: только имена, ключи равенства и подписи отчёта.

/** Тип: ключ равенства и подпись для отчёта. */
export interface TypeValue {
  /** Ключ равенства: прямое преобразование словаря даёт значение из базы. */
  readonly key: string;
  /** Подпись для отчёта: имя типа словами стороны. */
  readonly label: string;
}

/** Обязательность: значение и подпись; нет, когда цель её не выражает. */
export interface NullableValue {
  readonly value: boolean;
  readonly label: string;
}

/** Идентификатор: положение колонки относительно первичного ключа таблицы. */
export type IdentifierValue =
  | { readonly kind: 'identifier' }
  | { readonly kind: 'none' }
  | { readonly kind: 'absent' }
  | { readonly kind: 'other' }
  | { readonly kind: 'composite'; readonly columns: readonly string[] };

/** Ссылка: внешний ключ колонки. */
export type ReferenceValue =
  | { readonly kind: 'reference'; readonly target: string }
  | { readonly kind: 'none' }
  | { readonly kind: 'other' };

export interface ImageAttribute {
  /** Имя элемента схемы БД: order_item.customer_id. */
  readonly name: string;
  readonly type: TypeValue;
  readonly nullable?: NullableValue;
  readonly identifier?: IdentifierValue;
  readonly reference?: ReferenceValue;
}

export interface ImageEnumType {
  readonly name: string;
  /** Значения как упорядоченный перечень. */
  readonly values: readonly string[];
}

export interface ImageEntity {
  readonly name: string;
  readonly attributes: readonly ImageAttribute[];
}

export interface TargetImage {
  readonly entities: readonly ImageEntity[];
  readonly enumTypes: readonly ImageEnumType[];
}

/** Подпись идентификатора для отчёта. */
export function identifierLabel(value: IdentifierValue): string {
  switch (value.kind) {
    case 'identifier':
      return 'идентификатор';
    case 'none':
      return 'не идентификатор';
    case 'absent':
      return 'без первичного ключа';
    case 'other':
      return 'первичный ключ на другой колонке';
    case 'composite':
      return `составной первичный ключ ${value.columns.join(', ')}`;
  }
}

/** Подпись ссылки для отчёта. */
export function referenceLabel(value: ReferenceValue): string {
  switch (value.kind) {
    case 'reference':
      return `ссылка на ${value.target}`;
    case 'none':
      return 'внешнего ключа нет';
    case 'other':
      return 'внешний ключ не на колонку id';
  }
}

/** Идентификаторы равны: одинаковый вид, у составного — одинаковые колонки.
 * «Не идентификатор», «без первичного ключа» и «первичный ключ на другой
 * колонке» совместимы: все три говорят «колонка — не единственный первичный
 * ключ»; подписи различаются только у расхождения. */
export function identifiersEqual(a: IdentifierValue, b: IdentifierValue): boolean {
  const notIdentifier = (value: IdentifierValue): boolean =>
    value.kind === 'none' || value.kind === 'absent' || value.kind === 'other';
  if (notIdentifier(a) || notIdentifier(b)) {
    return notIdentifier(a) && notIdentifier(b);
  }
  if (a.kind !== b.kind) return false;
  if (a.kind === 'composite' && b.kind === 'composite') {
    return a.columns.join('\u{0}') === b.columns.join('\u{0}');
  }
  return true;
}

/** Ссылки равны: обе ссылки на одну таблицу или обе — не ссылки. */
export function referencesEqual(a: ReferenceValue, b: ReferenceValue): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'reference' && b.kind === 'reference') {
    return a.target === b.target;
  }
  return true;
}

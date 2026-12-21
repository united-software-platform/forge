// Доменная модель по MVP-минимуму формата Модели данных (ADR «Вывод данных наката»).
// Домен не знает о целевых системах: только Сущности, Атрибуты, перечисления и ссылки.

export type ScalarType =
  | 'string'
  | 'int32'
  | 'int64'
  | 'float'
  | 'double'
  | 'bool'
  | 'bytes';

export type AttributeType =
  | { readonly kind: 'identifier'; readonly idMessageFullName: string }
  | { readonly kind: 'enum'; readonly enumFullName: string }
  | { readonly kind: 'scalar'; readonly scalar: ScalarType }
  | { readonly kind: 'timestamp' }
  | { readonly kind: 'date' };

export interface DomainAttribute {
  /** Имя поля proto: customer_id. */
  readonly name: string;
  readonly type: AttributeType;
  /** Поле объявлено с optional — значение может отсутствовать. */
  readonly optional: boolean;
}

export interface DomainEnum {
  /** Короткое имя: OrderStatus. */
  readonly name: string;
  readonly fullName: string;
  /** Значения без нулевого (..._UNSPECIFIED). */
  readonly values: readonly string[];
}

export interface DomainEntity {
  /** Короткое имя: Order. */
  readonly name: string;
  /** Полное имя с пакетом: experience.orders.Order. */
  readonly fullName: string;
  /** Атрибуты в каноническом порядке: id первым, остальные по алфавиту имени. */
  readonly attributes: readonly DomainAttribute[];
}

export interface DomainModel {
  /** Сущности по алфавиту имени. */
  readonly entities: readonly DomainEntity[];
  /** Перечисления по алфавиту имени. */
  readonly enums: readonly DomainEnum[];
}

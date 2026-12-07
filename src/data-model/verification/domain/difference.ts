// Расхождение сверки: объект схемы БД, вид из закрытого перечня ADR и подписи
// сторон для отчёта. Порядковый номер вида задаёт сортировку отчёта.

export type DifferenceKind =
  | 'entityMissing'
  | 'entityExtra'
  | 'attributeMissing'
  | 'attributeExtra'
  | 'typeMismatch'
  | 'nullableMismatch'
  | 'identifierMismatch'
  | 'referenceMismatch'
  | 'enumMismatch';

export interface DifferenceKindInfo {
  readonly kind: DifferenceKind;
  /** Подпись вида в отчёте. */
  readonly label: string;
  /** Порядковый номер вида для сортировки отчёта. */
  readonly ordinal: number;
}

/** Закрытый перечень видов расхождений ADR в порядке сортировки отчёта. */
export const DIFFERENCE_KINDS: readonly DifferenceKindInfo[] = [
  { kind: 'entityMissing', label: 'Сущность — нет в базе', ordinal: 1 },
  { kind: 'entityExtra', label: 'Сущность — есть в базе, нет в черновике', ordinal: 2 },
  { kind: 'attributeMissing', label: 'Атрибут — нет в базе', ordinal: 3 },
  { kind: 'attributeExtra', label: 'Атрибут — есть в базе, нет в черновике', ordinal: 4 },
  { kind: 'typeMismatch', label: 'тип расходится', ordinal: 5 },
  { kind: 'nullableMismatch', label: 'обязательность расходится', ordinal: 6 },
  { kind: 'identifierMismatch', label: 'идентификатор расходится', ordinal: 7 },
  { kind: 'referenceMismatch', label: 'ссылка расходится', ordinal: 8 },
  { kind: 'enumMismatch', label: 'перечисление расходится', ordinal: 9 },
];

const KIND_INFO = new Map(DIFFERENCE_KINDS.map((info) => [info.kind, info]));

export function differenceKindInfo(kind: DifferenceKind): DifferenceKindInfo {
  const info = KIND_INFO.get(kind);
  if (info === undefined) {
    throw new Error(`неизвестный вид расхождения: ${kind}`);
  }
  return info;
}

export interface Difference {
  readonly kind: DifferenceKind;
  /** Имя элемента схемы БД: customer, order.customer_id, order_status. */
  readonly object: string;
  /** Подпись стороны черновика; нет — сторона в отчёте опускается. */
  readonly draft?: string;
  /** Подпись стороны базы данных; нет — сторона в отчёте опускается. */
  readonly base?: string;
}

/** Стабильный порядок расхождений отчёта: объект, вид, подписи. */
export function compareDifferences(a: Difference, b: Difference): number {
  if (a.object !== b.object) return a.object < b.object ? -1 : 1;
  const ordinalA = differenceKindInfo(a.kind).ordinal;
  const ordinalB = differenceKindInfo(b.kind).ordinal;
  if (ordinalA !== ordinalB) return ordinalA - ordinalB;
  if ((a.draft ?? '') !== (b.draft ?? '')) return (a.draft ?? '') < (b.draft ?? '') ? -1 : 1;
  if ((a.base ?? '') !== (b.base ?? '')) return (a.base ?? '') < (b.base ?? '') ? -1 : 1;
  return 0;
}

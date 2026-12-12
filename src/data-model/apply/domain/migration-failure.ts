// Правило исхода отказа Liquibase — одно на Накат и Сверку 2: отказ
// с собственными маркерами Liquibase — неприменимость Данных наката,
// доработка черновика её лечит; прочий отказ — среда. Чистая функция
// Домена; «Сверка» берёт её через публичный вход «Наката».

/** Прогон Liquibase: код возврата и весь вывод обоих потоков. */
export interface MigrationRun {
  readonly code: number;
  /** Всё, что Liquibase написал в поток ошибок и в вывод, — для классификации отказа. */
  readonly output: string;
}

/** Исход отказа Liquibase. */
export type MigrationFailureKind = 'none' | 'not-applicable' | 'environment';

/** Маркеры неприменимости — ошибки проверки changeset и его применения. */
const NOT_APPLICABLE_MARKERS = ['Validation Failed', 'Migration failed for change set'] as const;

/** Классифицирует прогон: код 0 — отказа нет; код больше 0 с маркером
 *  неприменимости — «not-applicable»; прочий отказ — «environment». */
export function migrationFailureKind(run: MigrationRun): MigrationFailureKind {
  if (run.code === 0) {
    return 'none';
  }
  const notApplicable = NOT_APPLICABLE_MARKERS.some((marker) => run.output.includes(marker));
  return notApplicable ? 'not-applicable' : 'environment';
}

/** Хвост вывода для сообщения отказа: последние limit знаков с многоточием. */
export function tailOutput(text: string, limit: number): string {
  const trimmed = text.trim();
  return trimmed.length <= limit ? trimmed : `…${trimmed.slice(trimmed.length - limit)}`;
}

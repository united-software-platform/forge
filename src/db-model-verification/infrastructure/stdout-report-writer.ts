// Вывод отчёта на stdout (D7): по строке на расхождение, отсортировано
// по объекту, виду и подписям, итог — последней строкой. Детерминирован:
// тот же черновик и та же база данных дают тот же текст.

import type { VerificationTarget } from '../application/contracts.ts';
import type { ReportWriter } from '../application/contracts.ts';
import { compareDifferences, differenceKindInfo } from '../domain/difference.ts';
import type { Difference } from '../domain/difference.ts';

export class StdoutReportWriter implements ReportWriter {
  write(target: VerificationTarget, differences: readonly Difference[]): void {
    for (const difference of [...differences].sort(compareDifferences)) {
      console.log(reportLine(difference));
    }
    console.log(
      differences.length === 0
        ? `Цель ${target}: сходится`
        : `Цель ${target}: расхождений ${differences.length}`,
    );
  }
}

/** Строка расхождения: «объект: вид (в черновике X, в базе Y)»,
 * отсутствующая сторона опускается; у перечня значений части разделяет «; »,
 * у прочих сторон — «, ». */
function reportLine(difference: Difference): string {
  const parts: string[] = [];
  if (difference.draft !== undefined) {
    parts.push(`в черновике ${difference.draft}`);
  }
  if (difference.base !== undefined) {
    parts.push(`в базе ${difference.base}`);
  }
  const label = differenceKindInfo(difference.kind).label;
  const separator = difference.kind === 'enumMismatch' ? '; ' : ', ';
  return parts.length === 0
    ? `${difference.object}: ${label}`
    : `${difference.object}: ${label} (${parts.join(separator)})`;
}

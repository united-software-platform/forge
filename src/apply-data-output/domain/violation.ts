// Нарушение — элемент, не отображающийся в цель: файл, строка, сообщение.

export interface Violation {
  /** Имя файла относительно модуля или имя файла конфигурации. */
  readonly file: string;
  /** Строка объявления, 1-based; 0 — строки нет (файл отсутствует). */
  readonly line: number;
  readonly message: string;
}

/** Стабильный порядок нарушений: файл, строка, сообщение. */
export function compareViolations(a: Violation, b: Violation): number {
  if (a.file !== b.file) return a.file < b.file ? -1 : 1;
  if (a.line !== b.line) return a.line - b.line;
  if (a.message !== b.message) return a.message < b.message ? -1 : 1;
  return 0;
}

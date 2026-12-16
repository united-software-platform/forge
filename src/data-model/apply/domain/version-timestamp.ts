// Объект-значение отметки времени имени файла changeset: 14 цифр
// yyyyMMddHHmmss по компонентам UTC с точностью до минуты. Отметку ставит
// сам Инструмент — текущий момент плюс минута на файл в порядке применения;
// шаг идёт по календарю UTC и переходит час, сутки и год. Неизменяем:
// шаг возвращает новую отметку.

/** Отметка времени имени файла changeset — 14 цифр yyyyMMddHHmmss UTC. */
export class VersionTimestamp {
  readonly digits: string;

  private constructor(digits: string) {
    if (!/^\d{14}$/.test(digits)) {
      throw new Error(`отметка времени не из 14 цифр: ${digits}`);
    }
    this.digits = digits;
  }

  /** Отметка из момента времени: компоненты UTC, секунды — нулевые. */
  static fromInstant(instant: Date): VersionTimestamp {
    const parts = [
      `${instant.getUTCFullYear()}`.padStart(4, '0'),
      `${instant.getUTCMonth() + 1}`.padStart(2, '0'),
      `${instant.getUTCDate()}`.padStart(2, '0'),
      `${instant.getUTCHours()}`.padStart(2, '0'),
      `${instant.getUTCMinutes()}`.padStart(2, '0'),
      '00',
    ];
    return new VersionTimestamp(parts.join(''));
  }

  /** Отметка из 14 цифр имени файла — позднейшая точка базового комплекта. */
  static fromDigits(digits: string): VersionTimestamp {
    return new VersionTimestamp(digits);
  }

  /** Шаг вперёд по календарю UTC — N минут. */
  plusMinutes(minutes: number): VersionTimestamp {
    return VersionTimestamp.fromInstant(new Date(this.toInstant().getTime() + minutes * 60_000));
  }

  private toInstant(): Date {
    return new Date(
      Date.UTC(
        Number(this.digits.slice(0, 4)),
        Number(this.digits.slice(4, 6)) - 1,
        Number(this.digits.slice(6, 8)),
        Number(this.digits.slice(8, 10)),
        Number(this.digits.slice(10, 12)),
      ),
    );
  }
}

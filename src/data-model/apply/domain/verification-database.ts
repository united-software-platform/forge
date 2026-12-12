// Объекты-значения координат Проверочной базы данных: имя базы данных
// и префикс индексов. Инструмент удаляет базу и индексы, поэтому имя обязано
// начинаться с forge_verification — тронуть чужое не получится: невалидное
// значение не создаётся, конструктор возвращает нарушение с текстом правила.
// Неизменяемы [DDD-013..DDD-014].

/** Имя базы данных — forge_verification или forge_verification_<суффикс>. */
const DATABASE_NAME_PATTERN = /^forge_verification(_[a-z0-9_]+)?$/;

/** Префикс индексов — forge_verification_ или forge_verification_<суффикс>_. */
const INDEX_PREFIX_PATTERN = /^forge_verification(_[a-z0-9_-]+)?_$/;

/** Максимальная длина имени базы данных PostgreSQL — 63 знака. */
const DATABASE_NAME_MAX_LENGTH = 63;

/** Имя базы данных Проверочной базы данных. */
export class VerificationDatabaseName {
  readonly value: string;

  private constructor(value: string) {
    this.value = value;
  }

  /** Имя по умолчанию — forge_verification. */
  static default(): VerificationDatabaseName {
    return new VerificationDatabaseName('forge_verification');
  }

  /** Создаёт имя; значение вне правила — нарушение с текстом правила. */
  static from(raw: string): VerificationDatabaseName {
    if (raw.length > DATABASE_NAME_MAX_LENGTH || !DATABASE_NAME_PATTERN.test(raw)) {
      throw new Error(
        `имя базы данных — forge_verification или forge_verification_<суффикс> из строчных латинских букв, цифр и подчёркивания: ${raw}`,
      );
    }
    return new VerificationDatabaseName(raw);
  }
}

/** Префикс индексов Проверочной базы данных. */
export class VerificationIndexPrefix {
  readonly value: string;

  private constructor(value: string) {
    this.value = value;
  }

  /** Префикс по умолчанию — forge_verification_. */
  static default(): VerificationIndexPrefix {
    return new VerificationIndexPrefix('forge_verification_');
  }

  /** Создаёт префикс; значение вне правила — нарушение с текстом правила. */
  static from(raw: string): VerificationIndexPrefix {
    if (!INDEX_PREFIX_PATTERN.test(raw)) {
      throw new Error(
        `префикс индексов — forge_verification_ или forge_verification_<суффикс>_ из строчных латинских букв, цифр, подчёркиваний и дефисов: ${raw}`,
      );
    }
    return new VerificationIndexPrefix(raw);
  }
}

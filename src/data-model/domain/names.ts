// Правила имён Модели данных: Сущность и перечисление — PascalCase, Атрибут —
// snake_case, значение перечисления — верхний регистр через подчёркивание,
// без префикса перечисления; пакет — строчные сегменты через точку.
// Пространство имён модуля выводится из проекта и модели записи рабочего
// каталога; обратный разбор пакета возвращает имена — дереву Модели проекта
// нужен разбор пакетов модуля. Обозначения Timestamp и Date заняты типами
// словаря (D2).

import { toSnakeCase } from './naming.ts';

const PASCAL_CASE = /^[A-Z][A-Za-z0-9]*$/;
const SNAKE_CASE = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;
const UPPER_SNAKE_CASE = /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/;
const PACKAGE_SEGMENT = /^[a-z][a-z0-9_]*$/;
const SEGMENT_NAME = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

/** Занятые обозначения типов: Сущность и перечисление с таким именем не создаются. */
export const RESERVED_TYPE_NAMES: readonly string[] = ['Timestamp', 'Date'];

/** Сущность и перечисление: PascalCase — Customer, OrderStatus. */
export function isPascalCase(name: string): boolean {
  return PASCAL_CASE.test(name);
}

/** Атрибут: snake_case — birth_date. */
export function isSnakeCase(name: string): boolean {
  return SNAKE_CASE.test(name);
}

/** Значение перечисления: верхний регистр через подчёркивание — NEW. */
export function isUpperSnakeCase(name: string): boolean {
  return UPPER_SNAKE_CASE.test(name);
}

/** Пакет модуля: строчные сегменты через точку — shop.orders; дефис недопустим. */
export function isPackageName(name: string): boolean {
  return name !== '' && name.split('.').every((segment) => PACKAGE_SEGMENT.test(segment));
}

/** Имя занято обозначением типа словаря — Timestamp или Date. */
export function isReservedTypeName(name: string): boolean {
  return RESERVED_TYPE_NAMES.includes(name);
}

/** Префикс имени значения перечисления: OrderStatus -> ORDER_STATUS_. */
export function enumValuePrefix(enumName: string): string {
  return `${toSnakeCase(enumName).toUpperCase()}_`;
}

/** Пространство имён модуля модели из записи рабочего каталога: пакет
 *  <проект>.<модель>.v1 и файл proto/<проект>/<модель>/v1/<модель>.proto —
 *  дефисы имён заменяются подчёркиваниями; v1 — версия пакета модели
 *  (решение 23 ADR формирования). Имя вне правила и сегмент пакета
 *  с цифры не называются — отказ с причиной. */
export class ModuleNamespace {
  readonly packageName: string;
  readonly modelFilePath: string;

  private constructor(packageName: string, modelFilePath: string) {
    this.packageName = packageName;
    this.modelFilePath = modelFilePath;
  }

  static from(project: string, model: string): ModuleNamespace {
    for (const [what, value] of [['проекта', project], ['модели', model]] as const) {
      if (!SEGMENT_NAME.test(value)) {
        throw new Error(
          `имя ${what} вне правила — строчные латинские буквы, цифры и дефисы, начинается и заканчивается буквой или цифрой: «${value}»`,
        );
      }
    }
    const segments = [project, model].map((name) => name.replace(/-/g, '_'));
    for (const segment of segments) {
      if (!PACKAGE_SEGMENT.test(segment)) {
        throw new Error(`сегмент «${segment}» начинается с цифры — пакет proto так не называется`);
      }
    }
    return new ModuleNamespace(
      `${segments[0]}.${segments[1]}.v1`,
      `proto/${segments[0]}/${segments[1]}/v1/${segments[1]}.proto`,
    );
  }

  /** Обратный разбор пакета модуля: `<проект>.<модель>.v1` — подчёркивания
   *  сегментов возвращаются дефисами имён, как их задаёт from. Пакет иного
   *  вида — не три сегмента, не v1, сегмент вне правила — null. */
  static parsePackage(packageName: string): { readonly project: string; readonly model: string } | null {
    const segments = packageName.split('.');
    if (segments.length !== 3 || segments[2] !== 'v1') {
      return null;
    }
    if (!segments.slice(0, 2).every((segment) => PACKAGE_SEGMENT.test(segment))) {
      return null;
    }
    return {
      project: segments[0].replace(/_/g, '-'),
      model: segments[1].replace(/_/g, '-'),
    };
  }
}

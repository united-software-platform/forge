// Правила имён черновика: Сущность и перечисление — PascalCase, Атрибут —
// snake_case, значение перечисления — верхний регистр через подчёркивание,
// без префикса перечисления; пакет — строчные сегменты через точку.
// Обозначения Timestamp и Date заняты типами словаря (D2).

import { toSnakeCase } from '../../data-model/domain/naming.ts';

const PASCAL_CASE = /^[A-Z][A-Za-z0-9]*$/;
const SNAKE_CASE = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;
const UPPER_SNAKE_CASE = /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/;
const PACKAGE_SEGMENT = /^[a-z][a-z0-9_]*$/;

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

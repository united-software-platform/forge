// Системные часы машины — реализация контракта часов Приложения [CLAR-021]:
// базовая отметка имён файлов changeset берётся из текущего момента.

import type { Clock } from '../application/contracts.ts';

/** Часы машины: текущий момент по системным часам. */
export class SystemClock implements Clock {
  now(): Date {
    return new Date();
  }
}

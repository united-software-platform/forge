// Генератор идентификаторов Изменения модели: UUID строчными — сегмент
// ключа S3 и имя рабочего каталога запуска.

import { randomUUID } from 'node:crypto';
import type { ChangeIdGenerator } from '../application/contracts.ts';

export class UuidChangeIdGenerator implements ChangeIdGenerator {
  next(): string {
    return randomUUID();
  }
}

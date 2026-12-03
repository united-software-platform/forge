// Контракты Приложения: сценарий «Сверка Модели из базы данных с черновиком»,
// его входной и выходной контракты и порты чтения и вывода [CLAR-010..012].
// Чтение модели и конфигурации — общие порты src/data-model/ [CQRS-003..006].

import type { DomainModel } from '../../data-model/domain/model.ts';
import type { Violation } from '../../data-model/domain/violation.ts';
import type { Difference } from '../domain/difference.ts';
import type { TargetImage } from '../domain/image.ts';

export type VerificationTarget = 'postgresql' | 'opensearch';

/** Координаты базы данных цели postgresql: схема — из конфигурации целей. */
export interface PostgresqlConnection {
  readonly kind: 'postgresql';
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly password: string;
  readonly database: string;
  readonly schema: string;
}

/** Координаты цели opensearch: префикс индексов — аргумент или конфигурация целей. */
export interface OpensearchConnection {
  readonly kind: 'opensearch';
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly password: string;
  readonly indexPrefix: string;
}

export type TargetConnection = PostgresqlConnection | OpensearchConnection;

/** Вход сценария: цель и несекретные координаты с секретом из окружения. */
export interface VerificationInput {
  readonly target: VerificationTarget;
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly password: string;
  /** Имя базы данных — обязательно для postgresql. */
  readonly database?: string;
  /** Переопределяет префикс индексов из конфигурации целей. */
  readonly indexPrefix?: string;
}

export type VerificationOutput =
  | { readonly status: 'matches' }
  | { readonly status: 'differences'; readonly differences: readonly Difference[] }
  | { readonly status: 'violations'; readonly violations: readonly Violation[] };

/** Порт построителя ожидаемого образа черновика. */
export interface DraftImageBuilder {
  build(model: DomainModel, target: VerificationTarget): TargetImage;
}

/** Порт чтения схемы БД цели — функция «Вывод Модели из базы данных». */
export interface TargetSchemaReader {
  read(connection: TargetConnection): Promise<TargetImage>;
}

/** Порт вывода отчёта. */
export interface ReportWriter {
  write(target: VerificationTarget, differences: readonly Difference[]): void;
}

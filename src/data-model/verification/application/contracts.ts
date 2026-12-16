// Контракты Приложения: сценарии «Сверки» — проверка черновика (Сверка 1)
// и сверка Модели из базы данных с черновиком (Сверка 3), их входные
// и выходные контракты и порты чтения и вывода [CLAR-010..012]. Чтение модели
// и конфигурации — порты контекста-владельца src/data-model/ [CQRS-003..006].

import type { DomainModel } from '../../index.ts';
import type { ModelSource } from '../../index.ts';
import type { Violation } from '../../index.ts';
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

/** Результат проверки черновика — контракт Сверки 1. */
export type DraftCheckResult =
  | { readonly kind: 'empty' }
  | { readonly kind: 'invalid'; readonly violations: readonly Violation[] }
  | { readonly kind: 'valid'; readonly model: DomainModel; readonly source: ModelSource };

/** Порт чтения модуля черновика: пустой модуль проверять нечего. */
export interface DraftModuleReader {
  isEmpty(): Promise<boolean>;
}

/** Результат компиляции черновика: источник из дескрипторов или нарушения. */
export type DraftCompilation =
  | { readonly kind: 'compiled'; readonly source: ModelSource }
  | { readonly kind: 'invalid'; readonly violations: readonly Violation[] };

/** Порт компиляции черновика: lint и сборка дескрипторов модуля. */
export interface DraftCompiler {
  compile(): Promise<DraftCompilation>;
}

/** Порт правил формата владельца: модель и нарушения из источника. */
export interface DraftRules {
  check(source: ModelSource): { readonly model: DomainModel; readonly violations: readonly Violation[] };
}

/** Проба миграций Liquibase: код возврата и весь вывод. */
export interface MigrationPreview {
  readonly code: number;
  readonly output: string;
}

/** Index JSON Данных наката: имя индекса без префикса — из имени файла. */
export interface ApplyIndexFile {
  readonly name: string;
  readonly body: string;
}

/** Порт репетиции применения — механизмы «Наката» без изменения состояния:
 *  целевая база, проба Liquibase update-sql, перечень индексов, чтение
 *  Index JSON и дополнений mapping; адаптер над публичным входом «Наката»
 *  [DDD-025..026]. */
export interface ApplyDataProbe {
  requireDatabase(): Promise<void>;
  previewMigrations(): Promise<MigrationPreview>;
  listIndices(): Promise<readonly string[]>;
  readIndexFiles(): Promise<readonly ApplyIndexFile[]>;
  readMappingFiles(): Promise<readonly ApplyIndexFile[]>;
}

/** Вход Сверки 2: префикс индексов Проверочной базы данных — для имён
 *  индексов и сообщений вывода; имена индексов базового комплекта — когда
 *  цель приведена к базовой Версии модели: на цели допустимы только они. */
export interface CheckApplyDataInput {
  readonly indexPrefix: string;
  readonly baseKitIndices?: readonly string[];
}

/** Выход Сверки 2 двух видов: applicable — применимы к обеим целям
 *  (код 0); not-applicable — не применимы (код 1); третий исход — ошибка
 *  окружения EnvironmentError, бросается (код 2). */
export type CheckApplyDataOutput =
  | { readonly status: 'applicable' }
  | { readonly status: 'not-applicable' };

/** Порт вывода строк Сверки 2: итоговые строки — по мере выполнения,
 *  поток пробы Liquibase — из инфраструктуры «Наката». */
export interface CheckApplyDataReporter {
  out(text: string): void;
  err(text: string): void;
}

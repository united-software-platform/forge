// Контракты Приложения: входы и выходы шести команд и порты чтения — Сверка 1,
// состояние проекта, вывод результата. Порты чтения объявлены здесь:
// их реализация обязана обратиться к инструментам [CQRS-003] (D3).

import type { DomainModel } from '../../index.ts';
import type { ModelSource } from '../../index.ts';
import type { Violation } from '../../index.ts';

/** Порт Сверки 1: одна сборка даёт модель, источник и нарушения (D4). */
export interface DraftValidator {
  check(): Promise<DraftCheckResult>;
}

export type DraftCheckResult =
  | { readonly kind: 'empty' }
  | { readonly kind: 'valid'; readonly model: DomainModel; readonly source: ModelSource }
  | { readonly kind: 'invalid'; readonly violations: readonly Violation[] };

/** Порт чтения состояния проекта для init. */
export interface ProjectStateReader {
  read(): Promise<ProjectState>;
}

/** Идентичность модуля из записи рабочего каталога: проект и модель. */
export interface WorkingCopyIdentity {
  readonly project: string;
  readonly model: string;
}

export interface ProjectState {
  readonly hasBufYaml: boolean;
  readonly hasProtoDir: boolean;
  readonly hasForgeYaml: boolean;
  /** Запись рабочего каталога .forge-work.json; нет или нечитаема — undefined. */
  readonly identity?: WorkingCopyIdentity;
}

/** Порт вывода результата: выполнено — в stdout, отказ — в stderr. */
export interface Reporter {
  report(output: CommandOutput): Promise<void>;
}

/** Причина отказа: для нарушений — файл и строка, для аргументов — только сообщение. */
export interface Refusal {
  readonly file?: string;
  readonly line?: number;
  readonly message: string;
}

/** Входные контракты команд: неизменяемы и логики не содержат [CLAR-009]. */
export interface AddEntityInput {
  readonly entityName: string;
}

export interface AddAttributeInput {
  readonly entityName: string;
  readonly attributeName: string;
  readonly typeDesignation: string;
  readonly optional: boolean;
}

export interface AddEnumInput {
  readonly enumName: string;
  readonly values: readonly string[];
}

export interface AddEnumValueInput {
  readonly enumName: string;
  readonly valueName: string;
}

export interface CheckModelInput {}

export type CommandOutput =
  | { readonly status: 'ok'; readonly messages: readonly string[] }
  | { readonly status: 'refused'; readonly refusals: readonly Refusal[] };

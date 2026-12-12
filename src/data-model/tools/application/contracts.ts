// Контракты Приложения операции «Инструмент»: определения инструментов,
// исполнитель команды, чтение материала проекта и вход с выходом сценария
// вызова [CLAR-010..012]. Реализации портов живут в Инфраструктуре.

import type { ToolName, ToolResult } from '../domain/tool.ts';

/** Файл материала проекта: путь относительно каталога проекта, размер
 *  в байтах, контрольная сумма SHA-256 и содержимое. */
export interface ProjectFile {
  readonly path: string;
  readonly size: number;
  readonly sha256: string;
  readonly content: string;
}

/** Команда Инструмента: файл команды относительно корня forge и аргументы —
 *  по одному, без оболочки; предел ожидания задаёт каталог инструментов. */
export interface ToolCommand {
  readonly script: string;
  readonly args: readonly string[];
  readonly timeoutMs: number;
}

/** Разобранный вызов: команда с согласием на сертификат, чтение материала
 *  или отказ разбора с причиной. Пути — те, что обязаны лежать внутри
 *  корня forge: сценарий проверяет их до запуска команды. */
export type ToolCall =
  | {
      readonly kind: 'command';
      readonly command: ToolCommand;
      readonly insecureTls: boolean;
      readonly paths: readonly string[];
    }
  | { readonly kind: 'read-draft'; readonly project: string }
  | { readonly kind: 'read-apply-data'; readonly project: string }
  | { readonly kind: 'invalid'; readonly reason: string };

/** Определение инструмента каталога [D4]. */
export interface ToolDefinition {
  readonly name: ToolName;
  readonly title: string;
  readonly description: string;
  /** Разбирает аргументы по строгой схеме; вне схемы — invalid с именем аргумента. */
  parseArguments(args: unknown): ToolCall;
}

/** Порт каталога инструментов: перечень и поиск по имени. */
export interface ToolDefinitions {
  list(): readonly ToolDefinition[];
  find(name: string): ToolDefinition | undefined;
}

/** Исход исполнения команды: результат либо отказ с причиной — превышен
 *  предел ожидания или вывода, команда не запустилась. */
export type ToolRunOutcome =
  | { readonly kind: 'completed'; readonly result: ToolResult }
  | { readonly kind: 'refused'; readonly reason: string };

/** Порт исполнителя команды: запуск процесса node без оболочки из корня
 *  forge с окружением сервера и добавками вызова. */
export interface ToolCommandRunner {
  run(command: ToolCommand, env: NodeJS.ProcessEnv): Promise<ToolRunOutcome>;
}

/** Порт чтения материала проекта: черновик и Данные наката. Материала
 *  нет — пустой перечень, не отказ. */
export interface ProjectFiles {
  readDraft(project: string): Promise<readonly ProjectFile[]>;
  readApplyData(project: string): Promise<readonly ProjectFile[]>;
}

/** Вход сценария вызова: имя инструмента и аргументы как их передал клиент. */
export interface InvokeToolInput {
  readonly name: string;
  readonly args: unknown;
}

/** Выход сценария: результат команды, файлы материала либо отказ
 *  с причиной — отказа без причины не бывает. */
export type InvokeToolOutput =
  | { readonly status: 'command'; readonly result: ToolResult }
  | { readonly status: 'files'; readonly files: readonly ProjectFile[] }
  | { readonly status: 'refused'; readonly reason: string };

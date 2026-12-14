// Домен операции «Инструмент»: закрытый перечень имён инструментов
// удалённого вызова, результат инструмента — повтор контракта команды —
// и правило «путь внутри корня forge». Правило лексическое: сегмент «..»
// запрещён целиком, абсолютный путь принимается только внутри корня.

/** Имена инструментов сервера — закрытый перечень [D4]. */
export const TOOL_NAMES = [
  'model_init',
  'model_add_enum',
  'model_add_entity',
  'model_add_attribute',
  'model_add_enum_value',
  'model_check',
  'model_apply_data_output',
  'model_apply_data_export',
  'model_apply_data_check',
  'model_db_verify',
  'model_versioning_open',
  'model_versioning_save',
  'model_versioning_publish',
  'model_versioning_clean',
  'verification_database_ping',
  'verification_database_prepare',
  'verification_database_apply',
  'verification_database_clean',
  'read_draft',
  'read_apply_data',
  'read_apply_data_kit',
] as const;

export type ToolName = (typeof TOOL_NAMES)[number];

/** Результат инструмента — выполненная команда с её кодом возврата
 *  и выводом; признак ok истинен при коде 0. */
export class ToolResult {
  readonly command: string;
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;

  constructor(fields: {
    readonly command: string;
    readonly exitCode: number;
    readonly stdout: string;
    readonly stderr: string;
  }) {
    this.command = fields.command;
    this.exitCode = fields.exitCode;
    this.stdout = fields.stdout;
    this.stderr = fields.stderr;
  }

  get ok(): boolean {
    return this.exitCode === 0;
  }
}

/** Путь внутри корня: непустой, без сегмента «..», абсолютный — только
 *  под корнем; относительный без «..» из корня не выходит. */
export function insideRoot(value: string, root: string): boolean {
  if (value === '') {
    return false;
  }
  if (value.split(/[\\/]/).includes('..')) {
    return false;
  }
  if (value.startsWith('/')) {
    return value === root || value.startsWith(`${root}/`);
  }
  return true;
}

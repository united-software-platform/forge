// Публичный вход операции «Инструмент»: перечень и тип имён инструментов,
// тип результата инструмента и файла проекта. Импорт внутренних файлов
// операции из другой операции запрещён — карта направлений не разрешает
// зависеть от «Инструмента» вовсе: он вызывает команды процессов.

export { TOOL_NAMES, insideRoot, ToolResult } from './domain/tool.ts';
export type { ToolName } from './domain/tool.ts';
export type { ProjectFile, ToolCommand, ToolDefinition, ToolDefinitions, ToolCommandRunner } from './application/contracts.ts';

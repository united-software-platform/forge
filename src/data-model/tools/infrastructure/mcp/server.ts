// MCP-сервер «forge-tools» 1.0.0: шестнадцать инструментов каталога —
// удалённый вызов команд Инструментов forge и чтение материала проекта.
// Ответ — структурированный результат и он же JSON-текстом; ненулевой код
// команды — результат, а не ошибка; отказ — ошибка инструмента с причиной:
// отказа без причины не бывает.

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { InvokeToolUseCase } from '../../application/invoke-tool.ts';
import { TOOL_CATALOG } from '../catalog.ts';

/** Сценарий вызова, который сервер связывает с инструментами MCP. */
export interface ToolsServerDeps {
  readonly invoke: InvokeToolUseCase;
}

function text(value: unknown): { type: 'text'; text: string }[] {
  return [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }];
}

/** Отказ — ошибка инструмента с причиной. */
function refusal(reason: string): { isError: boolean; content: { type: 'text'; text: string }[] } {
  return { isError: true, content: [{ type: 'text' as const, text: reason }] };
}

/** Регистрирует инструменты каталога на сервере MCP. */
export function createToolsServer(deps: ToolsServerDeps): McpServer {
  const server = new McpServer({ name: 'forge-tools', version: '1.0.0' });

  for (const definition of TOOL_CATALOG) {
    server.registerTool(
      definition.name,
      {
        title: definition.title,
        description: definition.description,
        inputSchema: definition.inputSchema,
      },
      async (args) => {
        const output = await deps.invoke.execute({ name: definition.name, args });
        if (output.status === 'refused') {
          return refusal(output.reason);
        }
        if (output.status === 'files') {
          const payload = { files: output.files };
          return { structuredContent: payload, content: text(payload) };
        }
        const payload = {
          command: output.result.command,
          exitCode: output.result.exitCode,
          stdout: output.result.stdout,
          stderr: output.result.stderr,
        };
        return { structuredContent: payload, content: text(payload) };
      },
    );
  }

  return server;
}

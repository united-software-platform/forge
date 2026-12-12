// Мост call — MCP-клиент из командной строки: без адреса запускает сервер
// по stdio и останавливает его, с адресом идёт к работающему серверу
// с заголовком авторизации. Выполненный вызов печатает stdout и stderr
// Инструмента и завершается его кодом; инструмент чтения печатает результат
// JSON и завершается нулём; отказ — код 3 с причиной в stderr.

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { HTTP_TOKEN_VARIABLE } from './serve.ts';

/** Ответ вызова инструмента — используемая мостом часть контракта SDK:
 *  isError задан только при отказе, structuredContent — когда он есть. */
interface ToolResponse {
  readonly isError?: boolean;
  readonly content: readonly { readonly type: string; readonly text?: string }[];
  readonly structuredContent?: unknown;
}

/** Исход вызова мостом: печать и код возврата команды cli.ts call. */
export interface CallOutcome {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface CallOptions {
  /** Файл команды сервера — мост запускает его по stdio. */
  readonly serverScript: string;
  readonly env: NodeJS.ProcessEnv;
}

const READ_TOOLS = new Set(['read_draft', 'read_apply_data']);

/** Вызывает инструмент и возвращает исход для печати. */
export async function callTool(
  options: CallOptions & {
    readonly name: string;
    readonly args: unknown;
    readonly httpAddress?: string;
  },
): Promise<CallOutcome> {
  const client = new Client({ name: 'forge-tools-call', version: '1.0.0' }, { capabilities: {} });
  const transport =
    options.httpAddress !== undefined
      ? httpTransport(options.httpAddress, options.env)
      : new StdioClientTransport({
          command: process.execPath,
          args: [options.serverScript, 'serve'],
          env: options.env as Record<string, string>,
        });
  try {
    await client.connect(transport);
    const response = (await client.callTool({
      name: options.name,
      arguments: (options.args ?? {}) as Record<string, unknown>,
    })) as ToolResponse;
    return outcomeOf(options.name, response);
  } finally {
    await client.close().catch(() => undefined);
  }
}

function httpTransport(address: string, env: NodeJS.ProcessEnv): StreamableHTTPClientTransport {
  const token = env[HTTP_TOKEN_VARIABLE];
  if (token === undefined || token.trim() === '') {
    throw new Error(`переменная окружения ${HTTP_TOKEN_VARIABLE} не задана: сетевой вызов без токена не выполняется`);
  }
  return new StreamableHTTPClientTransport(new URL(`http://${address}`), {
    requestInit: { headers: { authorization: `Bearer ${token.trim()}` } },
  });
}

/** Ответ сервера — исход моста: код Инструмента, JSON чтения или код 3. */
function outcomeOf(name: string, response: ToolResponse): CallOutcome {
  if (response.isError) {
    const reason = response.content
      .filter((part): part is { type: 'text'; text: string } => part.type === 'text' && part.text !== undefined)
      .map((part) => part.text)
      .join('\n');
    return { code: 3, stdout: '', stderr: `${reason}\n` };
  }

  const payload: unknown =
    response.structuredContent ??
    JSON.parse(
      response.content
        .filter((part): part is { type: 'text'; text: string } => part.type === 'text' && part.text !== undefined)
        .map((part) => part.text)
        .join(''),
    );

  if (READ_TOOLS.has(name)) {
    return { code: 0, stdout: `${JSON.stringify(payload, null, 2)}\n`, stderr: '' };
  }
  const result = payload as { command?: unknown; exitCode?: unknown; stdout?: unknown; stderr?: unknown };
  if (typeof result.exitCode !== 'number' || typeof result.stdout !== 'string' || typeof result.stderr !== 'string') {
    return { code: 3, stdout: '', stderr: 'ответ сервера не повторяет контракт команды\n' };
  }
  return { code: result.exitCode, stdout: result.stdout, stderr: result.stderr };
}

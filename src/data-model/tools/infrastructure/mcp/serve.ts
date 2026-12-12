// Транспорты сервера Инструментов: stdio по умолчанию — сервер запускает
// сам MCP-клиент; Streamable HTTP поверх node:http — без сеансов MCP,
// каждый запрос обслуживает новый экземпляр сервера. Заголовок
// Authorization сверяется с токеном до разбора запроса; без переменной
// FORGE_MCP_HTTP_TOKEN сетевой транспорт не стартует и называет её.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { InvokeToolUseCase } from '../../application/invoke-tool.ts';
import { toolDefinitions } from '../catalog.ts';
import { NodeToolCommandRunner } from '../command-runner.ts';
import { DirectoryProjectFiles } from '../project-files.ts';
import { createToolsServer } from './server.ts';

/** Переменная токена сетевого транспорта. */
export const HTTP_TOKEN_VARIABLE = 'FORGE_MCP_HTTP_TOKEN';

/** Адрес сетевого транспорта по умолчанию. */
export const HTTP_DEFAULT_ADDRESS = '127.0.0.1:8765';

export interface ServeOptions {
  readonly forgeRoot: string;
  readonly env: NodeJS.ProcessEnv;
}

/** Корень forge — от расположения этого файла: src/data-model/tools/
 *  infrastructure/mcp → пять уровней вверх. */
export const FORGE_ROOT = resolve(import.meta.dirname, '../../../../..');

/** Собирает сервер над сценарием вызова и инфраструктурой операции. */
export function buildToolsServer(options: ServeOptions): McpServer {
  const invoke = new InvokeToolUseCase({
    definitions: toolDefinitions,
    runner: new NodeToolCommandRunner({ forgeRoot: options.forgeRoot, env: options.env }),
    projectFiles: new DirectoryProjectFiles({ forgeRoot: options.forgeRoot }),
    forgeRoot: options.forgeRoot,
  });
  return createToolsServer({ invoke });
}

/** stdio: сервер запускается MCP-клиентом; живёт, пока открыт stdin. */
export async function serveStdio(options: ServeOptions): Promise<void> {
  const server = buildToolsServer(options);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  await new Promise<void>((resolvePromise) => {
    transport.onclose = () => resolvePromise();
    // Клиент закрыл stdin — конец сеанса: выходим, не дожидаясь сигнала.
    process.stdin.on('end', () => resolvePromise());
    process.stdin.on('close', () => resolvePromise());
  });
}

/** Streamable HTTP: токен сверяется до разбора запроса; без сеансов MCP —
 *  каждый запрос обслуживает новый экземпляр сервера. */
export function serveHttp(options: ServeOptions & { readonly address: string; readonly token: string }): Server {
  const [host, port] = splitAddress(options.address);
  const server = createServer((request, response) => {
    void handleHttpRequest(request, response, options);
  });
  server.listen(port, host);
  return server;
}

async function handleHttpRequest(
  request: IncomingMessage,
  response: ServerResponse,
  options: ServeOptions & { readonly token: string },
): Promise<void> {
  const expected = `Bearer ${options.token}`;
  if (request.headers.authorization !== expected) {
    response.writeHead(401, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: 'unauthorized' }));
    return;
  }
  if (request.method !== 'POST') {
    response.writeHead(405, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: 'method not allowed' }));
    return;
  }

  const body = await readBody(request);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  const mcpServer: McpServer = buildToolsServer(options);
  response.on('close', () => {
    void transport.close();
    void mcpServer.close();
  });
  try {
    await mcpServer.connect(transport);
    await transport.handleRequest(request, response, body);
  } catch {
    if (!response.headersSent) {
      response.writeHead(500, { 'content-type': 'application/json' });
    }
    response.end(JSON.stringify({ error: 'internal error' }));
  }
}

function readBody(request: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let data = '';
    request.on('data', (chunk: Buffer) => (data += chunk.toString('utf8')));
    request.on('end', () => {
      if (data === '') {
        resolve(undefined);
        return;
      }
      try {
        resolve(JSON.parse(data));
      } catch (error) {
        reject(error);
      }
    });
    request.on('error', reject);
  });
}

function splitAddress(address: string): [string, number] {
  const separator = address.lastIndexOf(':');
  if (separator === -1) {
    throw new Error(`адрес сетевого транспорта — <хост>:<порт>, получено: ${address}`);
  }
  const port = Number(address.slice(separator + 1));
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error(`порт адреса — целое положительное число, получено: ${address}`);
  }
  return [address.slice(0, separator), port];
}

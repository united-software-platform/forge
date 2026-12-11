// Транспорты сервера «Наряда» (D13): stdio по умолчанию — сервер запускает
// сам MCP-клиент; Streamable HTTP поверх node:http — без сеансов MCP, каждый
// запрос обслуживает новый экземпляр сервера над общим каталогом нарядов.
// Заголовок Authorization сверяется с токеном до разбора запроса; без
// переменной окружения сервер не стартует и называет её.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CreateWorkOrderUseCase } from '../../application/create-work-order.ts';
import { CancelWorkOrderUseCase } from '../../application/cancel-work-order.ts';
import { GetWorkOrderResultUseCase } from '../../application/get-work-order-result.ts';
import { GetWorkOrderStopSignUseCase } from '../../application/get-work-order-stop-sign.ts';
import { GetWorkOrderUseCase } from '../../application/get-work-order.ts';
import { StartWorkOrderUseCase } from '../../application/start-work-order.ts';
import { SubmitDecisionUseCase } from '../../application/submit-decision.ts';
import { StateRefresher } from '../../application/state-refresher.ts';
import { FileWorkOrderRepository } from '../files/repository.ts';
import { FileWorkOrderStore } from '../files/store.ts';
import { FileJournalReader } from '../files/journal-reader.ts';
import { FileDecisionSignal } from '../files/decision-signal.ts';
import { FileStopSignFilesReader } from '../files/stop-sign-files.ts';
import { FileStopSignal } from '../files/stop-signal.ts';
import { FileSupervisorLauncher } from '../files/launcher.ts';
import { WorkOrderKitExporter } from '../kit-exporter.ts';
import { createWorkOrderServer, type WorkOrderServerDeps } from './server.ts';

/** Переменная токена сетевого транспорта. */
export const HTTP_TOKEN_VARIABLE = 'WORK_ORDER_HTTP_TOKEN';

/** Адрес сетевого транспорта по умолчанию. */
export const HTTP_DEFAULT_ADDRESS = '127.0.0.1:8765';

export interface ServeOptions {
  readonly workOrdersDir: string;
  readonly forgeRoot: string;
  readonly destRoots: readonly string[];
  readonly env: NodeJS.ProcessEnv;
  /** Пределы ожидания — в тестах короче. */
  readonly runIdTimeoutMs?: number;
  readonly pollIntervalMs?: number;
  readonly takenTimeoutMs?: number;
  /** Ожидание выхода сеанса после сигнала остановки (D19). */
  readonly exitTimeoutMs?: number;
}

/** Собирает сценарии над общим каталогом нарядов — сервер без состояния. */
export function buildWorkOrderServerDeps(options: ServeOptions): WorkOrderServerDeps {
  const store = new FileWorkOrderStore(options.workOrdersDir);
  const repository = new FileWorkOrderRepository(options.workOrdersDir);
  const journal = new FileJournalReader(options.workOrdersDir);
  const signal = new FileDecisionSignal(options.workOrdersDir);
  const clock = { now: () => new Date() };
  const refresher = new StateRefresher({ store, repository, journal, clock });

  return {
    create: new CreateWorkOrderUseCase({
      store,
      repository,
      ids: { next: () => `wo-${randomBytes(6).toString('hex')}` },
    }),
    start: new StartWorkOrderUseCase({
      store,
      repository,
      refresher,
      launcher: new FileSupervisorLauncher({
        workOrdersDir: options.workOrdersDir,
        forgeRoot: options.forgeRoot,
        env: options.env,
      }),
      runIdTimeoutMs: options.runIdTimeoutMs ?? 60_000,
      pollIntervalMs: options.pollIntervalMs ?? 2_000,
    }),
    get: new GetWorkOrderUseCase({ refresher, signal }),
    submit: new SubmitDecisionUseCase({
      repository,
      refresher,
      signal,
      takenTimeoutMs: options.takenTimeoutMs ?? 15_000,
    }),
    result: new GetWorkOrderResultUseCase({
      refresher,
      kitExporter: new WorkOrderKitExporter({ workOrdersDir: options.workOrdersDir }),
      destRoots: options.destRoots,
    }),
    stopSign: new GetWorkOrderStopSignUseCase({
      refresher,
      files: new FileStopSignFilesReader(options.workOrdersDir),
      signal,
    }),
    cancel: new CancelWorkOrderUseCase({
      refresher,
      repository,
      signal: new FileStopSignal(options.workOrdersDir),
      exitTimeoutMs: options.exitTimeoutMs ?? 30_000,
    }),
  };
}

/** stdio: сервер запускается MCP-клиентом; живёт, пока открыт stdin. */
export async function serveStdio(options: ServeOptions): Promise<void> {
  const server = createWorkOrderServer(buildWorkOrderServerDeps(options));
  const transport = new StdioServerTransport();
  await server.connect(transport);
  await new Promise<void>((resolve) => {
    transport.onclose = () => resolve();
  });
}

/** Streamable HTTP: токен сверяется до разбора запроса; без сеансов MCP —
 *  каждый запрос обслуживает новый экземпляр сервера над тем же каталогом. */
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
  const mcpServer: McpServer = createWorkOrderServer(buildWorkOrderServerDeps(options));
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

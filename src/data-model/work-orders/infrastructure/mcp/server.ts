// MCP-сервер «Наряд» (D1, D13): семь инструментов со строгими схемами zod —
// неизвестный аргумент отвергается схемой. Каждый инструмент вызывает
// сценарий Приложения и возвращает его выходной контракт JSON-текстом;
// отказ — ошибкой инструмента с причиной: отказа без причины не бывает.

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { CancelWorkOrderUseCase } from '../../application/cancel-work-order.ts';
import type { CreateWorkOrderUseCase } from '../../application/create-work-order.ts';
import type { GetWorkOrderResultUseCase } from '../../application/get-work-order-result.ts';
import type { GetWorkOrderStopSignUseCase } from '../../application/get-work-order-stop-sign.ts';
import type { GetWorkOrderUseCase } from '../../application/get-work-order.ts';
import type { StartWorkOrderUseCase } from '../../application/start-work-order.ts';
import type { SubmitDecisionUseCase } from '../../application/submit-decision.ts';

/** Сценарии, которые сервер связывает с инструментами MCP. */
export interface WorkOrderServerDeps {
  readonly create: CreateWorkOrderUseCase;
  readonly start: StartWorkOrderUseCase;
  readonly get: GetWorkOrderUseCase;
  readonly submit: SubmitDecisionUseCase;
  readonly result: GetWorkOrderResultUseCase;
  readonly stopSign: GetWorkOrderStopSignUseCase;
  readonly cancel: CancelWorkOrderUseCase;
}

/** Аргументы запуска Рабочего процесса — все необязательные, с умолчаниями. */
const launchArguments = {
  project: z.string().optional(),
  package: z.string().optional(),
  database: z.string().optional(),
  index_prefix: z.string().optional(),
  max_attempts: z.number().int().positive().optional(),
  insecure_tls: z.boolean().optional(),
} as const;

function text(value: unknown): { type: 'text'; text: string }[] {
  return [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }];
}

/** Отказ сценария — ошибка инструмента с причиной. */
function refusal(reason: string): { isError: boolean; content: { type: 'text'; text: string }[] } {
  return { isError: true, content: [{ type: 'text' as const, text: reason }] };
}

/** Регистрирует инструменты Наряда на сервере MCP. */
export function registerWorkOrderTools(server: McpServer, deps: WorkOrderServerDeps): void {
  server.registerTool(
    'create_work_order',
    {
      title: 'Создать Наряд',
      description:
        'Создаёт Наряд с Намерением и аргументами запуска Рабочего процесса изменения модели; возвращает идентификатор Наряда. Неизвестные аргументы и значения вне правил процесса отвергаются.',
      inputSchema: z.strictObject({ intent: z.string(), ...launchArguments }),
    },
    async (args) => {
      const { intent, ...argumentsInput } = args;
      const output = await deps.create.execute({ intent, arguments: argumentsInput });
      return output.status === 'created' ? { content: text(output) } : refusal(output.reason);
    },
  );

  server.registerTool(
    'start_work_order',
    {
      title: 'Запустить Наряд',
      description:
        'Запускает Рабочий процесс изменения модели по Наряду; пока выполняется другой Наряд — отказ с его именем. Возвращает идентификаторы сеанса и запуска.',
      inputSchema: z.strictObject({ work_order_id: z.string() }),
    },
    async (args) => {
      const output = await deps.start.execute({ workOrderId: args.work_order_id });
      return output.status === 'started' ? { content: text(output) } : refusal(output.reason);
    },
  );

  server.registerTool(
    'get_work_order',
    {
      title: 'Состояние Наряда',
      description:
        'Возвращает состояние Наряда: положение выполнения, этапы и попытки, ход запуска — сообщения, работающие LLM-агенты, находки Сверки 3 и перечень стоп-знаков; ожидающий стоп-знак с отчётом, а после завершения — исход с причиной и отчёт.',
      inputSchema: z.strictObject({ work_order_id: z.string() }),
    },
    async (args) => {
      const output = await deps.get.execute({ workOrderId: args.work_order_id });
      return output.status === 'view' ? { content: text(output.view) } : refusal(output.reason);
    },
  );

  server.registerTool(
    'submit_decision',
    {
      title: 'Передать решение',
      description:
        'Передаёт решение на ожидающий стоп-знак: кто ответил, действие (продолжить, доработать, прекратить), причина доработки, новая редакция Намерения — только на стоп-знаке 1; на стоп-знаке 3 — формулировки сторон, и решают только люди.',
      inputSchema: z.strictObject({
        work_order_id: z.string(),
        decider: z.enum(['human', 'agent']),
        action: z.enum(['continue', 'rework', 'stop']).optional(),
        reason: z.string().optional(),
        intent: z.string().optional(),
        business: z.string().optional(),
        development: z.string().optional(),
      }),
    },
    async (args) => {
      const { work_order_id, ...decision } = args;
      const output = await deps.submit.execute({ workOrderId: work_order_id, decision });
      return output.status === 'submitted' ? { content: text(output) } : refusal(output.reason);
    },
  );

  server.registerTool(
    'get_work_order_stop_sign',
    {
      title: 'Стоп-знак Наряда',
      description:
        'Возвращает материал стоп-знака дословно: вопрос, отчёт, решение и ответ, если они были, и файлы с содержимым и контрольными суммами — черновик Модели данных на каждом стоп-знаке, Данные наката на стоп-знаках 2 и 3. Без question_id — ожидающий стоп-знак, а если Наряд не ждёт решения — последний стоп-знак текущего запуска.',
      inputSchema: z.strictObject({ work_order_id: z.string(), question_id: z.string().optional() }),
    },
    async (args) => {
      const output = await deps.stopSign.execute({
        workOrderId: args.work_order_id,
        questionId: args.question_id,
      });
      return output.status === 'view' ? { content: text(output.view) } : refusal(output.reason);
    },
  );

  server.registerTool(
    'cancel_work_order',
    {
      title: 'Остановить Наряд',
      description:
        'Останавливает выполняющийся или ожидающий Наряд: запуск завершается, Наряд переходит в «прерван» с причиной «остановлен вызвавшим» и допускает повторный запуск. Остановленный запуск оставляет Проверочную базу данных следующему запуску. Не идущий Наряд — отказ.',
      inputSchema: z.strictObject({ work_order_id: z.string() }),
    },
    async (args) => {
      const output = await deps.cancel.execute({ workOrderId: args.work_order_id });
      if (output.status === 'stopped' || output.status === 'stopping') {
        return { content: text(output) };
      }
      return refusal(output.reason);
    },
  );

  server.registerTool(
    'get_work_order_result',
    {
      title: 'Результат Наряда',
      description:
        'Возвращает результат Наряда: принятому — комплект Данных наката (манифест и файлы; с dest — записью на диск внутри разрешённых корней), отклонённому и не доведённому — исход и причину, выполняющемуся — состояние.',
      inputSchema: z.strictObject({ work_order_id: z.string(), dest: z.string().optional() }),
    },
    async (args) => {
      const output = await deps.result.execute({ workOrderId: args.work_order_id, dest: args.dest });
      if (output.status === 'not-found' || output.status === 'refused') {
        return refusal(output.reason);
      }
      return { content: text(output.status === 'kit' ? output.kit : output) };
    },
  );
}

/** Собирает сервер MCP с инструментами Наряда. */
export function createWorkOrderServer(deps: WorkOrderServerDeps): McpServer {
  const server = new McpServer({ name: 'forge-work-order', version: '1.0.0' });
  registerWorkOrderTools(server, deps);
  return server;
}

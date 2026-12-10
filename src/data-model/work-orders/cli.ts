// Файл команды контекста «Наряд»: serve — MCP-сервер (D13), run — супервизор
// запуска (D3), decision await — Инструмент ожидания решения (D6).
// Коды возврата: 0 — выполнено, 1 — время истекло или вопрос закрыт,
// 2 — ошибка вызова.

import { resolve } from 'node:path';
import { supervise } from './infrastructure/supervisor.ts';
import { awaitDecision, DECISION_AWAIT_DEFAULT_SECONDS } from './infrastructure/files/decision-await.ts';
import { HTTP_DEFAULT_ADDRESS, HTTP_TOKEN_VARIABLE, serveHttp, serveStdio } from './infrastructure/mcp/serve.ts';

const forgeRoot = resolve(import.meta.dirname, '../../..');

const argv = process.argv.slice(2);
const subcommand = argv[0];

const usage = 'вызов: cli.ts serve [--http [<адрес:порт>]] [--dest-root <каталог>] [--work-orders-dir <каталог>] | cli.ts run <наряд> | cli.ts decision await <наряд> <вопрос> [--timeout <секунды>]';

try {
  if (subcommand === 'run' && argv.length === 2) {
    const workOrdersDir = resolve(process.env.WORK_ORDERS_DIR ?? '.work-orders');
    await supervise(argv[1], { workOrdersDir, forgeRoot, env: process.env });
    process.exit(0);
  }

  if (subcommand === 'serve') {
    let httpAddress: string | undefined;
    let workOrdersDirName = '.work-orders';
    const destRoots: string[] = [];
    const rest = argv.slice(1);
    for (let i = 0; i < rest.length; i += 1) {
      const arg = rest[i];
      if (arg === '--http') {
        const value = rest[i + 1];
        if (value !== undefined && !value.startsWith('--')) {
          httpAddress = value;
          i += 1;
        } else {
          httpAddress = HTTP_DEFAULT_ADDRESS;
        }
      } else if (arg === '--dest-root' && rest[i + 1] !== undefined) {
        destRoots.push(resolve(rest[i + 1]));
        i += 1;
      } else if (arg === '--work-orders-dir' && rest[i + 1] !== undefined) {
        workOrdersDirName = rest[i + 1];
        i += 1;
      } else {
        process.stderr.write(`неизвестный флаг или не хватает значения: ${arg}\n${usage}\n`);
        process.exit(2);
      }
    }

    if (httpAddress !== undefined) {
      const token = process.env[HTTP_TOKEN_VARIABLE];
      if (token === undefined || token.trim() === '') {
        process.stderr.write(`переменная окружения ${HTTP_TOKEN_VARIABLE} не задана: сетевой транспорт без токена не стартует — задайте её в .env workspace\n`);
        process.exit(2);
      }
      const server = serveHttp({
        workOrdersDir: resolve(workOrdersDirName),
        forgeRoot,
        destRoots,
        env: process.env,
        address: httpAddress,
        token: token.trim(),
      });
      const address = server.address();
      console.log(`сервер Нарядов слушает ${typeof address === 'object' && address !== null ? `${address.address}:${address.port}` : httpAddress}`);
      process.on('SIGTERM', () => process.exit(0));
      // Процесс живёт, пока слушает сетевой сервер; останавливает сигнал.
      await new Promise(() => {});
    }

    await serveStdio({ workOrdersDir: resolve(workOrdersDirName), forgeRoot, destRoots, env: process.env });
    process.exit(0);
  }

  if (subcommand === 'decision' && argv[1] === 'await') {
    const workOrdersDir = resolve(process.env.WORK_ORDERS_DIR ?? '.work-orders');
    const rest = argv.slice(2);
    let workOrderId: string | undefined;
    let questionId: string | undefined;
    let timeoutSeconds = DECISION_AWAIT_DEFAULT_SECONDS;
    for (let i = 0; i < rest.length; i += 1) {
      const arg = rest[i];
      if (arg === '--timeout' && i + 1 < rest.length) {
        const parsed = Number(rest[i + 1]);
        if (!Number.isInteger(parsed) || parsed <= 0) {
          process.stderr.write('--timeout — целое положительное число секунд\n');
          process.exit(2);
        }
        timeoutSeconds = parsed;
        i += 1;
      } else if (workOrderId === undefined) {
        workOrderId = arg;
      } else if (questionId === undefined) {
        questionId = arg;
      } else {
        process.stderr.write(`лишний аргумент: ${arg}\n`);
        process.exit(2);
      }
    }
    if (workOrderId === undefined || questionId === undefined) {
      process.stderr.write(`${usage}\n`);
      process.exit(2);
    }
    const result = await awaitDecision({
      workOrdersDir,
      workOrderId,
      questionId,
      timeoutSeconds,
    });
    process.stdout.write(result.stdout);
    process.stderr.write(result.stderr);
    process.exit(result.code);
  }

  process.stderr.write(`${usage}\n`);
  process.exit(2);
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(2);
}

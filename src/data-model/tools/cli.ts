// Файл команды операции «Инструмент»: serve — MCP-сервер forge-tools
// (stdio по умолчанию, Streamable HTTP с токеном), call — мост вызова
// инструмента из командной строки. Коды возврата: 0 — выполнено,
// 1–2 — код вызванного Инструмента, 3 — вызов не выполнен, 2 — ошибка
// вызова самого файла команды.

import { HTTP_DEFAULT_ADDRESS, HTTP_TOKEN_VARIABLE, FORGE_ROOT, serveHttp, serveStdio } from './infrastructure/mcp/serve.ts';
import { callTool } from './infrastructure/mcp/bridge.ts';

const argv = process.argv.slice(2);
const usage =
  'вызов: cli.ts serve [--http [<адрес:порт>]] | cli.ts call <инструмент> <аргументы JSON> [--http <адрес:порт>]';

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

try {
  if (argv[0] === 'serve') {
    let httpAddress: string | undefined;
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
      } else {
        fail(`неизвестный флаг или не хватает значения: ${arg}\n${usage}`);
      }
    }

    if (httpAddress !== undefined) {
      const token = process.env[HTTP_TOKEN_VARIABLE];
      if (token === undefined || token.trim() === '') {
        fail(
          `переменная окружения ${HTTP_TOKEN_VARIABLE} не задана: сетевой транспорт без токена не стартует — задайте её в .env workspace`,
        );
      }
      const server = serveHttp({
        forgeRoot: FORGE_ROOT,
        env: process.env,
        address: httpAddress,
        token: token.trim(),
      });
      const address = server.address();
      console.log(
        `сервер Инструментов слушает ${typeof address === 'object' && address !== null ? `${address.address}:${address.port}` : httpAddress}`,
      );
      process.on('SIGTERM', () => process.exit(0));
      // Процесс живёт, пока слушает сетевой сервер; останавливает сигнал.
      await new Promise(() => {});
    }

    // Мост останавливает сервер сигналом — выходим чисто, без предупреждения
    // о незавершённом ожидании.
    process.on('SIGTERM', () => process.exit(0));
    await serveStdio({ forgeRoot: FORGE_ROOT, env: process.env });
    process.exit(0);
  }

  if (argv[0] === 'call') {
    const rest = argv.slice(1);
    let name: string | undefined;
    let argsJson: string | undefined;
    let httpAddress: string | undefined;
    for (let i = 0; i < rest.length; i += 1) {
      const arg = rest[i];
      if (arg === '--http' && rest[i + 1] !== undefined) {
        httpAddress = rest[i + 1];
        i += 1;
      } else if (name === undefined) {
        name = arg;
      } else if (argsJson === undefined) {
        argsJson = arg;
      } else {
        fail(`лишний аргумент: ${arg}\n${usage}`);
      }
    }
    if (name === undefined || argsJson === undefined) {
      fail(usage);
    }
    let args: unknown;
    try {
      args = JSON.parse(argsJson);
    } catch (error) {
      fail(`аргументы не разобраны как JSON: ${error instanceof Error ? error.message : String(error)}`);
    }

    const outcome = await callTool({
      name,
      args,
      httpAddress,
      serverScript: import.meta.filename,
      env: process.env,
    });
    process.stdout.write(outcome.stdout);
    process.stderr.write(outcome.stderr);
    // Код возврата — через exitCode: процесс завершится сам, когда вывод
    // дойдёт целиком. process.exit обрывал бы большой вывод — комплект
    // документом занимает мегабайты.
    process.exitCode = outcome.code;
  } else {
    fail(usage);
  }
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}

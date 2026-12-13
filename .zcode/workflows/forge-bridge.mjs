// Мост Рабочего процесса изменения модели — MCP-клиент из командной строки
// без зависимостей. Говорит с сервером Инструментов forge по Streamable HTTP,
// токен — переменная окружения FORGE_MCP_HTTP_TOKEN. Лежит рядом со сценарием
// процесса и переносится вместе с ним: ни код forge, ни его пакеты мосту не нужны.
// Выполненный вызов печатает stdout и stderr Инструмента и завершается его
// кодом; инструмент чтения печатает результат JSON и завершается нулём;
// всякий невыполненный вызов — код 3 с причиной в stderr.

const USAGE = 'вызов: forge-bridge.mjs call <инструмент> <аргументы JSON> [--http <адрес:порт>]';
// Адрес сервера по умолчанию — тот же, что у сетевого транспорта сервера.
const DEFAULT_ADDRESS = '127.0.0.1:8765';
// Переменная токена — та же, что у сетевого транспорта сервера.
const TOKEN_VARIABLE = 'FORGE_MCP_HTTP_TOKEN';
// Версия протокола, которую мост предлагает при знакомстве; сервер отвечает своей.
const PROTOCOL_VERSION = '2025-06-18';
// Сервер ждёт команду с Liquibase до 600 с; запас — на обмен по HTTP.
const WAIT_MS = 660_000;
const READ_TOOLS = new Set(['read_draft', 'read_apply_data']);

// Разбор аргументов: подкоманда call, инструмент, аргументы JSON, адрес.
function parseArgv(argv) {
  if (argv[0] !== 'call') {
    throw new Error(USAGE);
  }
  const parsed = { name: undefined, argsJson: undefined, address: DEFAULT_ADDRESS };
  const rest = argv.slice(1);
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === '--http' && rest[i + 1] !== undefined) {
      parsed.address = rest[i + 1];
      i += 1;
    } else if (parsed.name === undefined) {
      parsed.name = arg;
    } else if (parsed.argsJson === undefined) {
      parsed.argsJson = arg;
    } else {
      throw new Error(`лишний аргумент: ${arg}\n${USAGE}`);
    }
  }
  if (parsed.name === undefined || parsed.argsJson === undefined) {
    throw new Error(USAGE);
  }
  return parsed;
}

// Причина сбоя транспорта — по ошибке fetch, разбора ответа или статусу HTTP.
function transportFailure(error) {
  if (error.name === 'TimeoutError' || error.name === 'AbortError') {
    return `сервер не ответил за ${WAIT_MS / 1000} с`;
  }
  const code = error.cause?.code;
  if (code === 'ECONNREFUSED') {
    return 'соединение отклонено — по этому адресу никто не слушает; поднимите демон сервера Инструментов (в forge: mise daemons start tools-serve)';
  }
  if (error instanceof SyntaxError) {
    return `ответ не JSON: ${error.message}`;
  }
  if (error.cause === undefined) {
    return error.message;
  }
  return `${error.message}: ${code === undefined ? error.cause.message : code}`;
}

function httpFailure(status, text, address) {
  if (status === 401) {
    return `сервер отклонил токен (HTTP 401): значение ${TOKEN_VARIABLE} не совпадает с токеном сервера`;
  }
  const detail = text.trim().slice(0, 500);
  return `сервер ответил HTTP ${status}${detail === '' ? '' : `: ${detail}`}`;
}

// Один запрос JSON-RPC: ответ — объект JSON-RPC, уведомление — без ответа.
async function request(address, headers, message) {
  try {
    const response = await fetch(`http://${address}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(message),
      signal: AbortSignal.timeout(WAIT_MS),
    });
    const text = await response.text();
    if (!response.ok) {
      return { status: response.status, text };
    }
    return text === '' ? {} : JSON.parse(text);
  } catch (error) {
    throw new Error(`обращение к серверу Инструментов по адресу ${address}: ${transportFailure(error)}`);
  }
}

// Ответ сервера — исход моста: код Инструмента, JSON чтения или код 3.
function outcomeOf(name, message) {
  if (message.error !== undefined) {
    return { code: 3, stdout: '', stderr: `сервер вернул ошибку MCP: ${message.error.message}\n` };
  }
  const result = message.result ?? {};
  const texts = (result.content ?? [])
    .filter((part) => part.type === 'text' && part.text !== undefined)
    .map((part) => part.text);
  if (result.isError === true) {
    return { code: 3, stdout: '', stderr: `${texts.join('\n')}\n` };
  }
  let payload = result.structuredContent;
  if (payload === undefined) {
    try {
      payload = JSON.parse(texts.join(''));
    } catch {
      return { code: 3, stdout: '', stderr: 'ответ сервера не повторяет контракт команды\n' };
    }
  }
  if (READ_TOOLS.has(name)) {
    return { code: 0, stdout: `${JSON.stringify(payload, null, 2)}\n`, stderr: '' };
  }
  if (typeof payload?.exitCode !== 'number' || typeof payload.stdout !== 'string' || typeof payload.stderr !== 'string') {
    return { code: 3, stdout: '', stderr: 'ответ сервера не повторяет контракт команды\n' };
  }
  return { code: payload.exitCode, stdout: payload.stdout, stderr: payload.stderr };
}

// Вызов инструмента: знакомство, подтверждение, сам вызов.
async function callTool(name, args, address, token) {
  const base = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    authorization: `Bearer ${token}`,
  };
  const hello = await request(
    address,
    base,
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'forge-workflow-bridge', version: '1.0.0' },
      },
    },
  );
  if (hello.status !== undefined || typeof hello.result?.protocolVersion !== 'string') {
    throw new Error(
      hello.status === undefined
        ? `сервер по адресу ${address} не ответил на знакомство MCP`
        : httpFailure(hello.status, hello.text, address),
    );
  }
  const headers = { ...base, 'mcp-protocol-version': hello.result.protocolVersion };
  const ready = await request(address, headers, { jsonrpc: '2.0', method: 'notifications/initialized' });
  if (ready.status !== undefined) {
    throw new Error(httpFailure(ready.status, ready.text, address));
  }
  const reply = await request(address, headers, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } });
  if (reply.status !== undefined) {
    throw new Error(httpFailure(reply.status, reply.text, address));
  }
  return outcomeOf(name, reply);
}

try {
  const parsed = parseArgv(process.argv.slice(2));
  let args;
  try {
    args = JSON.parse(parsed.argsJson);
  } catch (error) {
    throw new Error(`аргументы не разобраны как JSON: ${error.message}`);
  }
  const token = process.env[TOKEN_VARIABLE];
  if (token === undefined || token.trim() === '') {
    throw new Error(`переменная окружения ${TOKEN_VARIABLE} не задана: вызов по HTTP без токена не выполняется`);
  }
  const outcome = await callTool(parsed.name, args ?? {}, parsed.address, token.trim());
  process.stdout.write(outcome.stdout);
  process.stderr.write(outcome.stderr);
  process.exitCode = outcome.code & 0xff;
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 3;
}

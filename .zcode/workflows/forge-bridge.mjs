// Мост Рабочего процесса изменения модели — MCP-клиент из командной строки
// без пакетов: только встроенные модули node и fetch. Говорит с сервером
// Инструментов forge по Streamable HTTP, токен — переменная окружения
// FORGE_MCP_HTTP_TOKEN. Лежит рядом со сценарием процесса и переносится
// вместе с ним: ни код forge, ни его пакеты мосту не нужны.
//
// Подкоманды:
// - call <инструмент> <аргументы JSON> — вызов Инструмента: печатает stdout
//   и stderr Инструмента и завершается его кодом; инструмент чтения печатает
//   результат JSON и завершается нулём;
// - deliver <аргументы JSON> — доставка Модели данных и комплекта Данных
//   наката в каталог назначения рабочего каталога: model/ — модуль модели,
//   kit/ — комплект; каждый файл на диске сверяется по SHA-256 с ответом
//   сервера;
// - inspect <назначение> — годится ли каталог назначения для доставки, без
//   обращения к серверу: не корень модуля buf, model/ и kit/ — каталоги.
// Коды возврата: 0 — выполнено; 1–2 — код вызванного Инструмента; 3 — вызов
// не выполнен (токен, сервер, аргументы); 4 — набор не доставлен: неполный
// комплект, назначение не подходит, посторонние файлы в назначении,
// расхождение сумм.

import { createHash } from 'node:crypto';
import { chmod, lstat, mkdir, readdir, readFile, rmdir, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';

const USAGE =
  'вызов: forge-bridge.mjs call <инструмент> <аргументы JSON> [--http <адрес:порт>] | ' +
  'forge-bridge.mjs deliver <аргументы JSON> [--http <адрес:порт>] | ' +
  'forge-bridge.mjs inspect <назначение>';
// Адрес сервера по умолчанию — тот же, что у сетевого транспорта сервера.
const DEFAULT_ADDRESS = '127.0.0.1:8765';
// Переменная токена — та же, что у сетевого транспорта сервера.
const TOKEN_VARIABLE = 'FORGE_MCP_HTTP_TOKEN';
// Версия протокола, которую мост предлагает при знакомстве; сервер отвечает своей.
const PROTOCOL_VERSION = '2025-06-18';
// Сервер ждёт команду с Liquibase до 600 с; запас — на обмен по HTTP.
const WAIT_MS = 660_000;
const READ_TOOLS = new Set(['read_draft', 'read_apply_data']);

// Раскладка доставки в каталоге назначения и запись прежней доставки.
const MODEL_DIR = 'model';
const KIT_DIR = 'kit';
const RECORD_NAME = '.forge-delivery.json';
const MODEL_ROOT_FILES = ['buf.yaml'];
const KIT_REQUIRED_FILES = ['manifest.json', 'apply.sh', 'README.md', 'changelogs/root-changelog.xml'];

/** Код Инструмента при чтении комплекта — печатается как результат вызова. */
class ToolOutcome extends Error {
  constructor(outcome) {
    super(`инструмент ответил кодом ${outcome.code}`);
    this.outcome = outcome;
  }
}

/** Набор не доставлен: вызов выполнен, а комплект или назначение не приняты — код 4. */
class Rejected extends Error {}

/** Ошибка окружения на стороне моста — каталог назначения не записался — код 2. */
class EnvironmentFailure extends Error {}

// Разбор аргументов после подкоманды: позиционные — по счёту, адрес — флагом --http.
function parseTail(rest, wanted) {
  const positional = [];
  let address = DEFAULT_ADDRESS;
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === '--http' && rest[i + 1] !== undefined) {
      address = rest[i + 1];
      i += 1;
    } else if (positional.length < wanted) {
      positional.push(arg);
    } else {
      throw new Error(`лишний аргумент: ${arg}\n${USAGE}`);
    }
  }
  if (positional.length < wanted) {
    throw new Error(USAGE);
  }
  return { positional, address };
}

/** Токен — из окружения; без него вызов по HTTP не выполняется. */
function readToken() {
  const value = process.env[TOKEN_VARIABLE];
  if (value === undefined || value.trim() === '') {
    throw new Error(`переменная окружения ${TOKEN_VARIABLE} не задана: вызов по HTTP без токена не выполняется`);
  }
  return value.trim();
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

// Сеанс с сервером: знакомство один раз, вызовы — по инструменту.
async function openSession(address, token) {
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
  return {
    async invoke(name, args) {
      const reply = await request(address, headers, {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name, arguments: args },
      });
      if (reply.status !== undefined) {
        throw new Error(httpFailure(reply.status, reply.text, address));
      }
      return outcomeOf(name, reply);
    },
  };
}

// Подкоманда call: один вызов Инструмента, вывод — на свои потоки.
async function runCall(rest) {
  const { positional: [name, argsJson], address } = parseTail(rest, 2);
  // Аргументы разбираются до обращения к серверу: отказ вызова не зависит от сети.
  const args = parseJson(argsJson) ?? {};
  const session = await openSession(address, readToken());
  const outcome = await session.invoke(name, args);
  process.stdout.write(outcome.stdout);
  process.stderr.write(outcome.stderr);
  process.exitCode = outcome.code & 0xff;
}

// --- Доставка ----------------------------------------------------------------

function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Безопасный относительный путь файла: сегменты без «..», «.» и пустых, не абсолютный. */
function safeRelative(path) {
  return (
    typeof path === 'string' &&
    path !== '' &&
    !isAbsolute(path) &&
    !path.includes('\\') &&
    !path.includes('\0') &&
    path.split('/').every((segment) => segment !== '..' && segment !== '.' && segment !== '')
  );
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`аргументы не разобраны как JSON: ${error.message}`);
  }
}

function readJson(text, label) {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${label}: ответ сервера не JSON: ${error.message}`);
  }
}

/** Отказ с перечнем проблем — набор не доставлен. */
function reject(problems) {
  if (problems.length > 0) {
    throw new Rejected(`набор не принят:\n  - ${problems.join('\n  - ')}`);
  }
}

/** Приёмка перечня файлов из ответа сервера: безопасный путь без повторов,
 *  объявленные размер и сумма равны содержимому. */
function acceptFiles(entries, label) {
  const problems = [];
  if (!Array.isArray(entries)) {
    return { accepted: [], paths: new Set(), problems: [`${label}: ответ — не перечень файлов`] };
  }
  const accepted = [];
  const paths = new Set();
  for (const entry of entries) {
    if (!safeRelative(entry?.path)) {
      problems.push(`${label}: путь вне каталога: ${String(entry?.path)}`);
      continue;
    }
    if (paths.has(entry.path)) {
      problems.push(`${label}: путь повторяется: ${entry.path}`);
      continue;
    }
    paths.add(entry.path);
    const binary = typeof entry.contentBase64 === 'string';
    if (!binary && typeof entry.content !== 'string') {
      problems.push(`${label}: нет содержимого: ${entry.path}`);
      continue;
    }
    const bytes = binary ? Buffer.from(entry.contentBase64, 'base64') : Buffer.from(entry.content, 'utf8');
    if (sha256Hex(bytes) !== entry.sha256 || bytes.length !== entry.size) {
      problems.push(`${label}: контрольная сумма не сошлась: ${entry.path}`);
      continue;
    }
    accepted.push({ path: entry.path, bytes, sha256: entry.sha256, size: bytes.length });
  }
  // Один путь набора не бывает и файлом, и каталогом другого файла набора.
  for (const path of paths) {
    for (const dir of ancestorDirs(path)) {
      if (paths.has(dir)) {
        problems.push(`${label}: файл набора — каталог другого файла: ${dir}`);
      }
    }
  }
  return { accepted, paths, problems };
}

/** Модуль модели — инструментом read_draft; файлы идут в model/. */
async function readModel(session, project) {
  const outcome = await session.invoke('read_draft', { project });
  if (outcome.code !== 0) {
    throw new Error(outcome.stderr.trim() || `read_draft ответил кодом ${outcome.code}`);
  }
  const { accepted, paths, problems } = acceptFiles(readJson(outcome.stdout, 'read_draft').files, 'модель');
  for (const required of MODEL_ROOT_FILES) {
    if (!paths.has(required)) {
      problems.push(`модель: нет ${required}`);
    }
  }
  if (![...paths].some((path) => path.startsWith('proto/') && path.split('/').pop() === 'model.proto')) {
    problems.push('модель: нет proto/**/model.proto');
  }
  reject(problems);
  return accepted.map((file) => ({ ...file, path: `${MODEL_DIR}/${file.path}`, source: MODEL_DIR }));
}

/** Комплект Данных наката — инструментом read_apply_data_kit; файлы идут в kit/. */
async function readKit(session, project) {
  const outcome = await session.invoke('read_apply_data_kit', { project });
  if (outcome.code !== 0) {
    throw new ToolOutcome(outcome);
  }
  const { accepted, paths, problems } = acceptFiles(readJson(outcome.stdout, 'комплект').files, 'комплект');
  for (const required of KIT_REQUIRED_FILES) {
    if (!paths.has(required)) {
      problems.push(`комплект: нет ${required}`);
    }
  }
  if (![...paths].some((path) => path.startsWith('opensearch/') && path.endsWith('.json') && !path.slice('opensearch/'.length).includes('/'))) {
    problems.push('комплект: нет Index JSON в opensearch/');
  }
  if (![...paths].some((path) => path.startsWith('liquibase_libs/'))) {
    problems.push('комплект: нет пакетов драйвера в liquibase_libs/');
  }
  // Манифест перечисляет файлы комплекта с суммами — каждый на месте.
  const manifestEntry = accepted.find((file) => file.path === 'manifest.json');
  if (manifestEntry === undefined) {
    problems.push('комплект: нет manifest.json');
  } else {
    let manifest;
    try {
      manifest = JSON.parse(manifestEntry.bytes.toString('utf8'));
    } catch {
      manifest = undefined;
    }
    if (!Array.isArray(manifest?.files)) {
      problems.push('комплект: manifest.json не разбирается');
    } else {
      for (const entry of manifest.files) {
        const file = accepted.find((candidate) => candidate.path === entry?.path);
        if (file === undefined) {
          problems.push(`комплект: файла манифеста нет: ${String(entry?.path)}`);
        } else if (file.sha256 !== entry.sha256 || file.size !== entry.size) {
          problems.push(`комплект: файл разошёлся с манифестом: ${entry.path}`);
        }
      }
    }
  }
  reject(problems);
  return accepted.map((file) => ({ ...file, path: `${KIT_DIR}/${file.path}`, source: KIT_DIR }));
}

/** Файлы дерева рекурсивно — пути относительно корня; ссылки не раскрываются. */
async function listEntries(root, prefix = '') {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') {
      return [];
    }
    throw error;
  }
  const found = [];
  for (const entry of entries) {
    const path = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      found.push(...(await listEntries(join(root, entry.name), path)));
    } else {
      found.push(path);
    }
  }
  return found;
}

/** Запись прежней доставки: перечень записанных файлов; нет или не разбирается — undefined. */
async function readRecord(destRoot) {
  let text;
  try {
    text = await readFile(join(destRoot, RECORD_NAME), 'utf8');
  } catch {
    return undefined;
  }
  try {
    const record = JSON.parse(text);
    const recorded = (file) =>
      typeof file?.path === 'string' && (file.path.startsWith(`${MODEL_DIR}/`) || file.path.startsWith(`${KIT_DIR}/`));
    if (record?.version !== 1 || !Array.isArray(record.files) || !record.files.every(recorded)) {
      return undefined;
    }
    return record;
  } catch {
    return undefined;
  }
}

function environmentFailure(action, path, error) {
  return new EnvironmentFailure(`не удалось ${action} ${path}: ${error.message}`);
}

/** Состояние пути без перехода по ссылке; пути нет — undefined. */
async function stateOf(path) {
  return lstat(path).catch((error) => {
    if (error.code === 'ENOENT') {
      return undefined;
    }
    throw error;
  });
}

/** Каталоги, в которые попадает файл набора: все предки пути файла. */
function ancestorDirs(path) {
  const segments = path.split('/');
  const dirs = [];
  for (let depth = 1; depth < segments.length; depth += 1) {
    dirs.push(segments.slice(0, depth).join('/'));
  }
  return dirs;
}

/** Назначение — относительный путь без «..»: пустые сегменты и «.» убираются. */
function destinationOf(value) {
  if (typeof value !== 'string') {
    throw new Error(`каталог назначения — строка\n${USAGE}`);
  }
  const destination = value.trim().split('/').filter((segment) => segment !== '' && segment !== '.').join('/');
  if (!safeRelative(destination)) {
    throw new Error(
      `каталог назначения — относительный путь без «..» внутри рабочего каталога, получено: ${value}`,
    );
  }
  return destination;
}

/** Назначение — корень модуля buf: в нём лежит buf.yaml, и вложенный модуль
 *  model/ попал бы в его сборку. Так бывает, когда процесс запущен в forge с
 *  проектом models/<имя>: умолчание назначения равно самому проекту. */
async function destinationProblems(destRoot, destination) {
  if ((await stateOf(destRoot))?.isDirectory() === false) {
    return [`назначение ${destination} — не каталог`];
  }
  if ((await stateOf(join(destRoot, 'buf.yaml'))) !== undefined) {
    return [
      `в назначении ${destination} лежит buf.yaml — это корень модуля buf: вложенный модуль model/ попал бы в его сборку; задайте другой destination`,
    ];
  }
  const problems = [];
  for (const dir of [MODEL_DIR, KIT_DIR]) {
    if ((await stateOf(join(destRoot, dir)))?.isDirectory() === false) {
      problems.push(`${dir} в назначении — не каталог`);
    }
  }
  return problems;
}

/** Запись доставки: осмотр назначения до записи, запись, сверка сумм,
 *  замена прежней доставки, запись доставки, перечень в stdout. */
async function writeDelivery(destRoot, destination, project, files) {
  const incoming = new Map(files.map((file) => [file.path, file]));

  // Осмотр до записи: назначение годится для доставки; каталоги по пути файлов
  // набора — каталоги, пути набора — обычные файлы или пустые, посторонних
  // файлов нет; иначе отказ без записи.
  const unsuitable = await destinationProblems(destRoot, destination);
  if (unsuitable.length > 0) {
    throw new Rejected(`доставка невозможна: ${unsuitable.join('; ')}`);
  }
  const problems = [];
  const dirs = new Map();
  for (const path of incoming.keys()) {
    for (const dir of ancestorDirs(path)) {
      if (!dirs.has(dir)) {
        dirs.set(dir, path);
      }
    }
  }
  for (const [dir, path] of dirs) {
    if ((await stateOf(join(destRoot, dir)))?.isDirectory() === false) {
      problems.push(`${dir} — не каталог, а доставка пишет в него ${path}`);
    }
  }

  const record = await readRecord(destRoot);
  const recorded = new Set(record === undefined ? [] : record.files.map((file) => file.path));
  const existing = new Set();
  for (const dir of [MODEL_DIR, KIT_DIR]) {
    for (const path of await listEntries(join(destRoot, dir), dir)) {
      existing.add(path);
      if (recorded.has(path)) {
        continue;
      }
      const file = incoming.get(path);
      const onDisk = file === undefined ? undefined : await readFile(join(destRoot, path)).catch(() => undefined);
      // Файл по пути набора с тем же содержимым доставка перепишет без изменений.
      if (file !== undefined && onDisk !== undefined && sha256Hex(onDisk) === file.sha256) {
        continue;
      }
      problems.push(
        file === undefined
          ? `${path} — не из комплекта и не записан доставкой`
          : `${path} — не записан доставкой, а содержимое отличается от доставляемого`,
      );
    }
  }
  for (const path of incoming.keys()) {
    const state = await stateOf(join(destRoot, path));
    if (state !== undefined && !state.isFile()) {
      problems.push(`${path} — не обычный файл`);
    }
  }
  if (problems.length > 0) {
    throw new Rejected(
      `в назначении ${destination} есть файлы, которые доставка не записывала:\n  - ${problems.join('\n  - ')}\nуберите их или укажите другой destination`,
    );
  }

  const written = [];
  try {
    for (const file of files) {
      const target = join(destRoot, file.path);
      await mkdir(dirname(target), { recursive: true }).catch((error) => {
        throw environmentFailure('создать каталог для', file.path, error);
      });
      await writeFile(target, file.bytes).catch((error) => {
        throw environmentFailure('записать', file.path, error);
      });
      written.push(file.path);
    }
    await chmod(join(destRoot, KIT_DIR, 'apply.sh'), 0o755).catch((error) => {
      throw environmentFailure('сделать исполняемым', `${KIT_DIR}/apply.sh`, error);
    });

    // Сверка: перечитанный с диска файл равен сумме из ответа сервера.
    const mismatched = [];
    for (const file of files) {
      const onDisk = await readFile(join(destRoot, file.path)).catch((error) => {
        throw environmentFailure('перечитать', file.path, error);
      });
      if (sha256Hex(onDisk) !== file.sha256) {
        mismatched.push(file.path);
      }
    }
    if (mismatched.length > 0) {
      throw new Rejected(`контрольные суммы на диске не сошлись с ответом сервера:\n  - ${mismatched.join('\n  - ')}`);
    }

    // Прежняя доставка: исчезнувшие из комплекта файлы удаляются, опустевшие каталоги — тоже.
    const removed = [];
    for (const path of recorded) {
      if (incoming.has(path) || !existing.has(path)) {
        continue;
      }
      await rm(join(destRoot, path)).catch((error) => {
        throw environmentFailure('удалить файл прежней доставки', path, error);
      });
      removed.push(path);
    }
    for (const path of removed) {
      let dir = dirname(join(destRoot, path));
      while (dir !== destRoot && dir.startsWith(`${destRoot}/`)) {
        try {
          await rmdir(dir);
        } catch (error) {
          // Непустой или уже убранный каталог остаётся; выше идут только по опустевшим.
          if (error.code === 'ENOTEMPTY' || error.code === 'ENOENT') {
            break;
          }
          throw environmentFailure('убрать опустевший каталог', dir.slice(destRoot.length + 1), error);
        }
        dir = dirname(dir);
      }
    }

    await writeFile(
      join(destRoot, RECORD_NAME),
      `${JSON.stringify(
        {
          version: 1,
          project,
          files: files.map((file) => ({ path: file.path, sha256: file.sha256, size: file.size })),
        },
        null,
        2,
      )}\n`,
      'utf8',
    ).catch((error) => {
      throw environmentFailure('записать запись доставки', RECORD_NAME, error);
    });
    return removed;
  } catch (error) {
    // Неудача посреди записи: файлы этой доставки убираются — назначение не
    // остаётся наполовину записанным. Остальные файлы не трогаются.
    const left = [];
    await Promise.all(
      written.map((path) =>
        rm(join(destRoot, path), { force: true }).catch(() => {
          left.push(path);
        }),
      ),
    );
    const tail = left.length === 0 ? '' : `; не удалось убрать файлы неудачной доставки: ${left.sort().join(', ')}`;
    throw error instanceof Rejected ? new Rejected(error.message + tail) : new EnvironmentFailure(error.message + tail);
  }
}

// Подкоманда deliver: прочитать Модель и комплект по MCP, записать в назначение.
async function runDeliver(rest) {
  const { positional: [argsJson], address } = parseTail(rest, 1);
  const input = parseJson(argsJson);
  const keys = input !== null && typeof input === 'object' && !Array.isArray(input) ? Object.keys(input) : [];
  if (
    keys.length !== 2 ||
    !keys.includes('project') ||
    !keys.includes('destination') ||
    typeof input.project !== 'string' ||
    typeof input.destination !== 'string'
  ) {
    throw new Error(`аргументы доставки — JSON-объект с project и destination\n${USAGE}`);
  }
  const destination = destinationOf(input.destination);

  const session = await openSession(address, readToken());
  const model = await readModel(session, input.project);
  const kit = await readKit(session, input.project);
  const files = [...model, ...kit];
  const removed = await writeDelivery(resolve(destination), destination, input.project, files);

  process.stdout.write(
    `${JSON.stringify(
      {
        destination,
        files: files.map((file) => ({ path: file.path, source: file.source, size: file.size, sha256: file.sha256 })),
        removed,
      },
      null,
      2,
    )}\n`,
  );
  process.exitCode = 0;
}

// Подкоманда inspect: годится ли назначение для доставки — без обращения к серверу.
async function runInspect(rest) {
  const { positional: [value] } = parseTail(rest, 1);
  const destination = destinationOf(value);
  const problems = await destinationProblems(resolve(destination), destination);
  if (problems.length > 0) {
    throw new Rejected(`назначение не подходит для доставки:\n  - ${problems.join('\n  - ')}`);
  }
  process.stdout.write(`${JSON.stringify({ destination })}\n`);
  process.exitCode = 0;
}

try {
  const [subcommand, ...rest] = process.argv.slice(2);
  if (subcommand === 'call') {
    await runCall(rest);
  } else if (subcommand === 'deliver') {
    await runDeliver(rest);
  } else if (subcommand === 'inspect') {
    await runInspect(rest);
  } else {
    throw new Error(USAGE);
  }
} catch (error) {
  if (error instanceof ToolOutcome) {
    process.stdout.write(error.outcome.stdout);
    process.stderr.write(error.outcome.stderr);
    process.exitCode = error.outcome.code & 0xff;
  } else {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = error instanceof Rejected ? 4 : error instanceof EnvironmentFailure ? 2 : 3;
  }
}
